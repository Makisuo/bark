"""Integration checks with synthetic extensions and a disposable WebKit store."""

import json
import os
import tempfile
import time
import unittest
from pathlib import Path

from lab import RUNE, Process, fixture, lifecycle, trace, worker_copy
from report import worker_trace


@unittest.skipUnless(os.environ.get("BARK_WEBKIT_PROBE"), "compile the WebKit probe first")
class WebKitTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(dir="/private/tmp")
        self.addCleanup(directory.cleanup)
        server = fixture()
        self.server = server.__enter__()
        self.addCleanup(server.__exit__, None, None, None)
        self.path = Path(directory.name).resolve() / "extension"
        self.path.mkdir()
        self.proc = Process(
            Path(os.environ["BARK_WEBKIT_PROBE"]),
            directory.name,
            self.server,
            [str(self.server.server_port), "--bark-identity"],
        )
        self.addCleanup(self.proc.close)

    def install(self, **fields):
        manifest = {
            "manifest_version": 3,
            "name": "Bark",
            "version": "1",
            "description": "Test",
            **fields,
        }
        (self.path / "manifest.json").write_text(json.dumps(manifest))
        return self.proc.call({"op": "install", "path": str(self.path), "extension": "a" * 32})

    def test_sites_and_exclusions(self):
        (self.path / "test.js").write_text("document.documentElement.dataset.excluded = 'ran'")
        (self.path / "test.css").write_text("body { color: red }")
        info = self.install(
            host_permissions=["https://required.example/*"],
            optional_host_permissions=["https://optional.example/*"],
            externally_connectable={"matches": ["https://external.example/*"]},
            content_scripts=[
                {
                    "js": ["test.js"],
                    "matches": ["http://127.0.0.1/*", "file:///*"],
                    "exclude_matches": ["http://127.0.0.1/*"],
                },
                {"css": ["test.css"], "matches": ["https://*.styles.example/path/*"]},
            ],
        )
        self.assertEqual(
            info["hosts"],
            [
                "http://127.0.0.1/*",
                "https://*.styles.example/path/*",
                "https://required.example/*",
            ],
        )
        self.assertFalse(self.visit("excluded"))

    def visit(self, marker):
        self.proc.call({"op": "navigate", "url": self.server.url})
        time.sleep(0.35)
        page = self.proc.call(
            {
                "op": "script",
                "target": "site",
                "code": f"({{control: window.control, marker: !!document.documentElement.dataset.{marker}}})",
            }
        )
        self.assertTrue(page["control"])
        return page["marker"]

    def test_content_only(self):
        (self.path / "test.js").write_text("document.documentElement.dataset.included = 'ran'")
        info = self.install(content_scripts=[{"js": ["test.js"], "matches": ["<all_urls>"]}])
        self.assertEqual(info["hosts"], ["*://*/*"])
        self.assertTrue(self.visit("included"))

    def test_worker_failure_does_not_prevent_unload(self):
        (self.path / "worker.js").write_text("throw new Error('test failure')")
        self.install(background={"service_worker": "worker.js"})
        with self.assertRaises(RuntimeError):
            self.proc.call({"op": "worker"})
        self.assertTrue(self.proc.call({"op": "errors"}))
        self.assertTrue(self.proc.call({"op": "unload"}))

    def test_worker_trace_retains_the_original_error(self):
        manifest = {
            "manifest_version": 3,
            "name": "Bark",
            "version": "1",
            "description": "Test",
            "background": {"service_worker": "worker.js"},
        }
        (self.path / "manifest.json").write_text(json.dumps(manifest))
        (self.path / "worker.js").write_text('(() => { throw new Error("worker sentinel") })()')
        result = {}
        trace(self.proc, self.path, {"id": "a" * 32}, manifest, self.server, result)
        message, location = worker_trace(result, manifest)
        self.assertIn("worker sentinel", message)
        self.assertTrue(location.startswith("worker.js:1:"), location)
        self.assertTrue(result["unloaded"])

    def test_worker_constants_and_event_delivery(self):
        manifest = {
            "manifest_version": 3,
            "name": "Bark",
            "version": "1",
            "description": "Test",
            "background": {"service_worker": "worker.js", "type": "module"},
            "permissions": [
                "tabs",
                "storage",
                "webNavigation",
                "scripting",
                "declarativeNetRequest",
                "webRequest",
            ],
            "host_permissions": ["http://127.0.0.1/*"],
        }
        (self.path / "manifest.json").write_text(json.dumps(manifest))
        (self.path / "worker.js").write_text('import "./listeners.js";')
        (self.path / "listeners.js").write_text("""
            const {runtime, webNavigation: nav, storage, scripting, declarativeNetRequest, webRequest} = chrome
            const record = (key, value) => storage.local.set({[key]: value})
            record("constants", [scripting.ExecutionWorld.ISOLATED, scripting.ExecutionWorld.MAIN,
                declarativeNetRequest.RuleActionType.MODIFY_HEADERS, declarativeNetRequest.ResourceType.CSP_REPORT,
                webRequest.OnHeadersReceivedOptions.EXTRA_HEADERS, typeof chrome.proxy])
            const events = []
            const note = (kind, data) => { events.push([kind, data]); record("events", events) }
            const listener = details => note("history", details)
            nav.onHistoryStateUpdated.addListener(listener)
            nav.onHistoryStateUpdated.addListener(listener)
            nav.onReferenceFragmentUpdated.addListener(details => note("hash", details))
            nav.onCreatedNavigationTarget.addListener(details => note("target", details))
            nav.onTabReplaced.addListener(details => note("replaced", details))
            runtime.onUpdateAvailable.addListener(({version}) => {
                nav.onHistoryStateUpdated.removeListener(listener)
                record("removed", !nav.onHistoryStateUpdated.hasListener(listener) && !nav.onHistoryStateUpdated.hasListeners())
                record("version", version)
            })
            runtime.onSuspend.addListener(() => record("suspended", true))
            // Progress markers for the test. The adapter registered its listeners first, so when
            // these run it has already seen the same commit or URL change.
            nav.onCommitted.addListener(({frameId, url}) => frameId === 0 && record("committed", url))
            chrome.tabs.onUpdated.addListener((tabId, {url}) => url && record("seen", url))
        """)
        copy, _ = worker_copy(self.path, manifest, self.proc.home, self.server.key, compat=True)
        self.assertEqual(json.loads((copy / "manifest.json").read_text()), manifest)
        self.proc.call({"op": "install", "path": str(copy), "extension": "a" * 32})
        self.assertTrue(self.proc.call({"op": "worker"}))
        self.proc.call({"op": "document"})

        def script(code, target="site"):
            return self.proc.call({"op": "script", "target": target, "code": code})

        def until(condition):
            # Wait for the worker to record each step before the next. WebKit batches a tab's
            # changes into one tabs.onUpdated, read when the batch fires, so a second URL change
            # before then replaces the first, and the adapter sees one history change, not two.
            return script(
                f"""(async () => {{
                for (let i = 0; i < 200; i++) {{
                    const state = await chrome.storage.local.get(null)
                    if ({condition}) return state
                    await new Promise(resolve => setTimeout(resolve, 25))
                }}
                return chrome.storage.local.get(null)
            }})()""",
                "document",
            )

        def delivered(count):
            return until(f"state.events?.length >= {count}")

        self.proc.call({"op": "navigate", "url": self.server.url})
        until(f"state.committed === {json.dumps(self.server.url)}")
        script('history.pushState(null, "", "/new")')
        delivered(1)
        script('history.replaceState(null, "", "/edit")')
        delivered(2)
        script('location.hash = "fragment"')
        delivered(3)
        self.proc.call({"op": "openRelated"})
        delivered(4)
        self.proc.call({"op": "replaceRelated"})
        delivered(5)
        self.assertTrue(lifecycle(self.proc, {"type": "update", "version": "2.0"}))
        script('history.pushState(null, "", "/ignored")')
        # The worker has handled the change once its own listener records it.
        until('state.seen?.endsWith("/ignored")')
        self.assertTrue(lifecycle(self.proc, {"type": "suspend"}))
        state = until("state.suspended")
        self.assertEqual(
            state["constants"],
            ["ISOLATED", "MAIN", "modifyHeaders", "csp_report", "extraHeaders", "undefined"],
        )
        self.assertEqual(state["version"], "2.0")
        self.assertTrue(state["removed"])
        self.assertTrue(state["suspended"])
        events = state.get("events", [])
        self.assertEqual(
            [kind for kind, _ in events],
            ["history", "history", "hash", "target", "replaced"],
            events,
        )
        self.assertTrue(events[0][1]["url"].endswith("/new"))
        self.assertEqual(events[0][1]["tabId"], events[3][1]["sourceTabId"])
        self.assertEqual(events[3][1]["tabId"], events[4][1]["replacedTabId"])
        self.assertTrue(self.proc.call({"op": "unload"}))

    @unittest.skipUnless(RUNE.is_file(), "build the Chromium-enabled Rune host first")
    def test_constants_match_chromium(self):
        manifest = {
            "manifest_version": 3,
            "name": "Bark Lab Constants",
            "version": "1",
            "description": "Compare enum values",
            "background": {"service_worker": "worker.js"},
            "permissions": [
                "storage",
                "scripting",
                "declarativeNetRequest",
                "webRequest",
                "notifications",
                "idle",
                "offscreen",
                "proxy",
                "downloads",
                "management",
                "identity",
                "privacy",
                "tabGroups",
                "debugger",
                "printerProvider",
            ],
        }
        (self.path / "manifest.json").write_text(json.dumps(manifest))
        (self.path / "worker.js").write_text("""
            const values = {}
            for (const key of ["runtime", "webRequest", "declarativeNetRequest", "scripting", "notifications", "idle","proxy","offscreen","downloads","management","identity","privacy","tabGroups","debugger","printerProvider"]) {
                for (const [name, value] of Object.entries(chrome[key])) {
                    if (/^[A-Z]/.test(name) && value && typeof value === "object") {
                        values[key + "." + name] = value
                    }
                }
            }
            values.redirect = chrome.identity.getRedirectURL("done")
            values.groupNone = chrome.tabGroups.TAB_GROUP_ID_NONE
            chrome.management.getSelf().then(info=>{
                values["management.getSelf"] = info
                chrome.storage.local.set({values})
            })
        """)
        code = """(async () => {
            for (let i=0; i<40; i++) {
                const {values} = await chrome.storage.local.get("values")
                if (values) return values
                await new Promise(resolve => setTimeout(resolve, 25))
            }
            throw new Error("Missing worker constants")
        })()"""
        chromium = Process(RUNE, self.proc.home, self.server, ["rune"])
        self.addCleanup(chromium.close)

        def send(op, tag="Result", **fields):
            return chromium.call(
                dict(
                    op=op,
                    id=0 if op == "extensions" else 2,
                    profile="lab",
                    store="lab",
                    root=self.proc.home + "/Chromium",
                    engine="chromium",
                    **fields,
                ),
                tag,
            )

        installed = send("extensions", action="load", path=str(self.path))
        store_id = next(x["id"] for x in installed if x["name"] == manifest["name"])
        send("create", "Ready", popup="1")
        send("navigate", "Finish", url=f"chrome-extension://{store_id}/manifest.json")
        reference = send("script", code=code, awaitPromise=True)
        copy, _ = worker_copy(self.path, manifest, self.proc.home, self.server.key, compat=True)
        self.proc.call({"op": "install", "path": str(copy), "extension": store_id})
        self.assertTrue(self.proc.call({"op": "worker"}))
        self.proc.call({"op": "document"})
        actual = self.proc.call({"op": "script", "target": "document", "code": code})
        self.assertGreaterEqual(len(actual), 23)
        for group in (
            "management.getSelf",
            "downloads.DangerType",
            "downloads.InterruptReason",
            "management.ExtensionInstallType",
        ):
            self.assertIn(group, actual)
        for group, values in actual.items():
            self.assertEqual(values, reference[group], group)

    def adapted_worker(self, code, permissions, *, policy_snapshots=(), **fields):
        manifest = {
            "manifest_version": 3,
            "name": "Bark",
            "version": "1",
            "description": "Test",
            "background": {"service_worker": "worker.js"},
            "permissions": ["storage", *permissions],
            **fields,
        }
        (self.path / "manifest.json").write_text(json.dumps(manifest))
        (self.path / "worker.js").write_text(code)
        copy, _ = worker_copy(
            self.path,
            manifest,
            self.proc.home,
            self.server.key,
            compat=True,
            policy_snapshots=policy_snapshots,
        )
        self.proc.call({"op": "install", "path": str(copy), "extension": "a" * 32, "compat": True})
        self.assertTrue(self.proc.call({"op": "worker"}))
        self.proc.call({"op": "document"})

    def document(self, code):
        return self.proc.call({"op": "script", "target": "document", "code": code})

    def state(self, key):
        return self.document(
            f"""(async () => {{
            for (let i=0; i<60; i++) {{
                const state = await chrome.storage.local.get(null)
                if (Object.hasOwn(state, {json.dumps(key)})) return state
                await new Promise(resolve => setTimeout(resolve, 25))
            }}
            throw new Error("Missing state")
        }})()"""
        )

    def test_request_filter_and_detached_regex_check(self):
        self.adapted_worker(
            """
            const event = chrome.webRequest.onBeforeRequest
            const hits = []
            const listen = ({url}) => { hits.push(new URL(url).pathname); chrome.storage.local.set({hits}) }
            const filter = Object.freeze({
                types: Object.freeze(["webbundle","script"]),
                urls: Object.freeze(["http://127.0.0.1/neutral.js*", "ws://*/*","wss://*/*"])
            })
            event.addListener(listen, filter)
            const rejected = []
            for (const invalid of [
                {types:["webbundle"], urls:["<all_urls>"]},
                {urls:["ws://*/*"]},
                {types:["bogus","script"], urls:["<all_urls>"]},
            ]) {
                const unexpected = () => chrome.storage.local.set({leak:true})
                try {event.addListener(unexpected,invalid)}
                catch {rejected.push(!event.hasListener(unexpected))}
            }
            const check = chrome.declarativeNetRequest.isRegexSupported
            Promise.all([check({regex:"^https://(.*)/amp",requireCapturing:true}),check({regex:"["})])
              .then(([yes,no])=>chrome.storage.local.set({rejected, regex:[yes.isSupported,no.isSupported]}))
        """,
            ["webRequest", "declarativeNetRequest"],
            host_permissions=["http://127.0.0.1/*"],
        )
        self.proc.call({"op": "navigate", "url": self.server.url})
        self.state("hits")
        time.sleep(0.15)
        result = self.state("regex")
        self.assertEqual(result["hits"], ["/neutral.js"])
        self.assertIn("/pogoadkit.js", self.server.hits)
        self.assertNotIn("leak", result)
        self.assertEqual(result["rejected"], [True] * 3)
        self.assertEqual(result["regex"], [True, False])
        stats = {}
        self.assertTrue(lifecycle(self.proc, {"type": "suspend"}, stats))
        self.assertEqual(stats["narrowed"], 1)

    def test_optional_notifications_stay_unavailable(self):
        self.adapted_worker(
            "chrome.storage.local.set({available: !!chrome.notifications})",
            [],
            optional_permissions=["notifications"],
        )
        self.assertFalse(self.state("available")["available"])

    def test_isolated_notification_inbox(self):
        self.adapted_worker(
            """
            const n = chrome.notifications
            const note = {title:"Hello", message:"Before", type:"basic", iconUrl:"icon.png", buttons:[{title:"Open"}]}
            const events = []
            function record(...args) { events.push(args); chrome.storage.local.set({events}) }
            n.onClicked.addListener(id=>record("click",id))
            n.onButtonClicked.addListener((id,index)=>record("button",id,index))
            n.onClosed.addListener((id,user)=>record("closed",id,user))
            n.onPermissionLevelChanged.addListener(async level=>{
                record("permission",level)
                if(level === "denied"){
                    let denied = false
                    try {await n.create(note)} catch {denied=true}
                    n.create(note,id=>chrome.storage.local.set({denied, noId:id === undefined}))
                }
            })
            ;(async()=>{
                const auto = await n.create(note)
                await n.clear(auto)
                await new Promise(resolve=>n.create("fixed",note,resolve))
                const changed = await n.update("fixed",{message:"After"})
                const all = await new Promise(resolve=>n.getAll(resolve))
                chrome.storage.local.set({auto, changed, all, permission: await n.getPermissionLevel()})
            })()
        """,
            ["notifications"],
        )
        state = self.state("all")
        self.assertEqual(state["permission"], "granted")
        self.assertEqual(state["all"], {"fixed": True})
        self.assertTrue(state["changed"])
        self.assertTrue(state["auto"])

        def interact(action, **args):
            payload = json.dumps(dict(action=action, token=self.server.key, **args))
            return self.document(
                f"""new Promise((resolve,reject) => {{
                const channel = new BroadcastChannel("bark-lab-inbox")
                const request = {payload}
                const timer = setTimeout(()=>reject(new Error("Missing reply")),1000)
                channel.onmessage = ({{data}}) => {{
                    if (data.token !== request.token) return
                    clearTimeout(timer)
                    channel.close()
                    resolve(data.items || data.ok)
                }}
                channel.postMessage(request)
            }})"""
            )

        self.assertEqual(interact("inspect")["fixed"]["message"], "After")
        self.assertTrue(interact("click", id="fixed"))
        self.assertFalse(interact("button", id="fixed", index=3))
        self.assertTrue(interact("button", id="fixed", index=0))
        self.assertTrue(interact("dismiss", id="fixed"))
        self.assertFalse(interact("click", id="fixed"))
        self.assertTrue(interact("permission", level="denied"))
        result = self.state("noId")
        self.assertTrue(result["denied"])
        self.assertTrue(result["noId"])
        self.assertEqual(
            result["events"],
            [
                ["closed", state["auto"], False],
                ["click", "fixed"],
                ["button", "fixed", 0],
                ["closed", "fixed", True],
                ["permission", "denied"],
            ],
        )
        self.assertEqual(interact("inspect"), {})
        self.assertTrue(self.proc.call({"op": "unload"}))

    def test_detached_regex_result_drives_native_request_blocking(self):
        self.adapted_worker(
            """
            const rules = chrome.declarativeNetRequest
            const check = rules.isRegexSupported
            const regex = "/pogoadkit[.]js"
            ;(async () => {
                const {isSupported} = await check({regex})
                if (!isSupported) return
                await rules.updateDynamicRules({addRules:[{
                    id:1, priority:1,
                    condition:{regexFilter:regex,resourceTypes:[rules.ResourceType.SCRIPT]},
                    action:{type:rules.RuleActionType.BLOCK}
                }]})
                await chrome.storage.local.set({ready:true})
            })()
        """,
            ["declarativeNetRequest"],
            host_permissions=["http://127.0.0.1/*"],
        )
        self.assertTrue(self.state("ready")["ready"])
        self.proc.call({"op": "navigate", "url": self.server.url})
        page = self.proc.call(
            {"op": "script", "target": "site", "code": "[window.control, window.failed]"}
        )
        self.assertEqual(page, [True, True])
        self.assertIn("/neutral.js", self.server.hits)
        self.assertNotIn("/pogoadkit.js", self.server.hits)

    def test_signed_out_identity_and_read_only_privacy(self):
        self.adapted_worker(
            """
            const {identity, privacy, tabGroups} = chrome
            ;(async()=>{
                const info = await new Promise(resolve=>identity.getProfileUserInfo(resolve))
                const accounts = await identity.getAccounts()
                const policy = privacy.network.webRTCIPHandlingPolicy
                const before = await policy.get({})
                const failures = await Promise.allSettled([
                    identity.getAuthToken({interactive:true}), identity.launchWebAuthFlow({}),
                    policy.set({value:"disable_non_proxied_udp"}), policy.clear({}),
                    tabGroups.get(1)
                ])
                const after = await new Promise(resolve=>policy.get({},resolve))
                chrome.storage.local.set({info,accounts,before,after,groups:await tabGroups.query({}),
                    url:identity.getRedirectURL("done"),errors:failures.map(x=>x.status)})
            })()
            """,
            ["identity", "identity.email", "privacy", "tabGroups"],
        )
        result = self.state("errors")
        self.assertEqual(result["info"], {"id": "", "email": ""})
        self.assertEqual(result["accounts"], [])
        self.assertEqual(result["groups"], [])
        self.assertEqual(result["url"], "https://" + "a" * 32 + ".chromiumapp.org/done")
        self.assertEqual(
            result["before"], {"value": "default", "levelOfControl": "not_controllable"}
        )
        self.assertEqual(result["after"], result["before"])
        self.assertEqual(result["errors"], ["rejected"] * 5)
        stats = {}
        self.assertTrue(lifecycle(self.proc, {"type": "suspend"}, stats))
        self.assertEqual(
            [stats[k] for k in ("identityReads", "redirects", "privacyReads", "groupQueries")],
            [2, 1, 2, 1],
        )

    def test_worker_and_document_use_barks_webkit_identity(self):
        self.adapted_worker("chrome.storage.local.set({agent:navigator.userAgent})", [])
        agent = self.state("agent")["agent"]
        page = self.document("navigator.userAgent")
        self.assertRegex(page, r" Version/[0-9.]+ Safari/605\.1\.15$")
        # WebKit creates a worker's context with its own default agent and sends the
        # controller's in a separate message, which the first worker can start before. About
        # 1 start in 100 under load keeps the default, and no public API orders the two.
        # Accept that default, and nothing else.
        self.assertIn(agent, (page, page.rsplit(" Version/", 1)[0]))

    def test_alarm_copy_keeps_native_event_and_methods(self):
        self.adapted_worker(
            """
            const copy = {...chrome.alarms}
            const hit = alarm => {
                if(alarm.name === "deliver") chrome.storage.local.set({delivered:alarm.name})
            }
            copy.onAlarm.addListener(hit)
            ;(async()=>{
                if ((await chrome.storage.local.get("scheduled")).scheduled) return
                await copy.create("remove",{when:Date.now()+60000})
                const entry = await chrome.alarms.get("remove")
                await copy.clear("remove")
                await copy.create("deliver",{when:Date.now()+100})
                const scheduled = (await chrome.alarms.getAll()).map(a=>a.name)
                await chrome.storage.local.set({entry:entry.name,scheduled,listener:chrome.alarms.onAlarm.hasListener(hit)})
            })()
            """,
            ["alarms"],
        )
        result = self.state("scheduled")
        self.assertEqual(result["entry"], "remove")
        self.assertTrue(result["listener"])
        self.assertEqual(result["scheduled"], ["deliver"])
        stats = {}
        self.assertTrue(lifecycle(self.proc, {"type": "suspend"}, stats))
        self.assertTrue(stats["alarmCopy"])
        # Scheduling still works when delivery is broken. WebKit rounds short
        # alarms to 30 seconds, and may restart the worker to deliver this one.
        self.proc.deadline = time.monotonic() + 55
        deadline = time.monotonic() + 45
        while time.monotonic() < deadline:
            if self.document('chrome.storage.local.get("delivered")').get("delivered") == "deliver":
                return
            time.sleep(1)
        self.fail("Native alarm listener did not receive the scheduled alarm")

    def test_required_service_listeners_and_failures(self):
        self.adapted_worker(
            """
            const events=[]
            const {printerProvider,debugger:debug,gcm,runtime} = chrome
            const detach = (target,reason) => {events.push(reason);debug.onDetach.removeListener(detach)}
            debug.onDetach.addListener(detach)
            printerProvider.onGetPrintersRequested.addListener(reply=>{events.push("printers");reply([])})
            gcm.onMessagesDeleted.addListener(()=>events.push("deleted"))
            runtime.onUserScriptMessage.addListener((message,sender)=>{
                chrome.storage.local.set({["round"+events.length]:[...events,message.type,sender.id]})
            })
            Promise.allSettled([debug.attach({tabId:1},"1.3"),debug.sendCommand({},""),
                gcm.register([]),gcm.send({})]).then(async results=>{
                chrome.storage.local.set({failures:results.map(r=>r.status),targets:await debug.getTargets()})
            })
            """,
            ["debugger", "userScripts", "printerProvider", "gcm"],
        )
        result = self.state("failures")
        self.assertEqual(result["failures"], ["rejected"] * 4)
        self.assertEqual(result["targets"], [])
        stats = {}
        self.assertTrue(lifecycle(self.proc, {"type": "services"}, stats))
        self.assertEqual(stats["serviceEvents"], 4)
        self.assertEqual(
            self.state("round3")["round3"],
            ["printers", "deleted", "target_closed", "bark-lab-probe", "a" * 32],
        )
        self.assertTrue(lifecycle(self.proc, {"type": "services"}, stats))
        self.assertEqual(stats["serviceEvents"], 7)

    def test_optional_services_stay_unavailable(self):
        self.adapted_worker(
            """
            chrome.storage.local.set({types:[typeof chrome.identity,typeof chrome.privacy,
              typeof chrome.tabGroups,typeof chrome.printerProvider,typeof chrome.debugger,
              typeof chrome.gcm,typeof chrome.runtime.onUserScriptMessage]})
            """,
            [],
            optional_permissions=[
                "identity",
                "privacy",
                "tabGroups",
                "debugger",
                "userScripts",
                "printerProvider",
                "gcm",
            ],
        )
        self.assertEqual(self.state("types")["types"], ["undefined"] * 7)

    def test_loopback_connection_reports_failure_without_contacting_fixture(self):
        self.adapted_worker(
            """
            const socket=new WebSocket("ws://127.0.0.1:PORT/")
            const events=[socket.readyState]
            try {socket.send("not sent")} catch(e){events.push(e.name)}
            socket.addEventListener("error",()=>events.push("error"))
            socket.onclose=e=>chrome.storage.local.set({events:[...events,e.code,socket.readyState]})
            """.replace("PORT", str(self.server.server_port)),
            [],
        )
        self.assertEqual(self.state("events")["events"], [0, "InvalidStateError", "error", 1006, 3])
        self.assertFalse(self.server.hits)
        stats = {}
        self.assertTrue(lifecycle(self.proc, {"type": "suspend"}, stats))
        self.assertEqual(stats["localSockets"], 1)

    def test_self_metadata_without_catalog_access(self):
        self.adapted_worker(
            """
            const m = chrome.management
            m.getSelf(first => {
                first.permissions.length = 0
                m.getSelf().then(second=>chrome.storage.local.set({
                    second, kind:m.ExtensionInstallType.DEVELOPMENT,
                    hidden:[typeof m.get,typeof m.getAll,typeof m.onInstalled,typeof chrome.downloads]
                }))
            })
            """,
            ["offscreen"],
            optional_permissions=["management", "downloads"],
            host_permissions=["https://example.com/*"],
        )
        result = self.state("second")
        self.assertEqual(result["hidden"], ["undefined"] * 4)
        info = result["second"]
        self.assertEqual(info["id"], "a" * 32)
        self.assertEqual(info["installType"], result["kind"])
        self.assertEqual(info["permissions"], ["offscreen", "storage"])
        self.assertEqual(info["hostPermissions"], ["https://example.com/*"])

    def test_management_events_follow_the_disposable_catalog(self):
        self.adapted_worker(
            """
            const m=chrome.management
            const history=[]
            for(const key of ["onInstalled","onDisabled","onEnabled","onUninstalled"]){
                const listen=async value=>{
                    const id=typeof value==="string"?value:value.id
                    if (typeof value !== "string") value.enabled = !value.enabled
                    const rows=await new Promise(resolve=>m.getAll(resolve))
                    const found=await m.get(id).catch(()=>null)
                    history.push([key,rows.length,found?.enabled??null])
                    await chrome.storage.local.set({[key]:history})
                }
                m[key].addListener(listen)
                m[key].addListener(listen)
            }
            m.getAll().then(rows=>chrome.storage.local.set({initial:rows.length}))
            """,
            ["management"],
        )
        self.assertEqual(self.state("initial")["initial"], 1)
        stats = {}
        expected = []
        for action, key, enabled in [
            ("install", "onInstalled", True),
            ("disable", "onDisabled", False),
            ("enable", "onEnabled", True),
            ("uninstall", "onUninstalled", None),
        ]:
            self.assertTrue(lifecycle(self.proc, {"type": "management", "action": action}, stats))
            expected.append([key, 1 if enabled is None else 2, enabled])
            self.assertEqual(self.state(key)[key], expected)
        self.assertEqual(stats["managementEvents"], 4)
        self.assertTrue(lifecycle(self.proc, {"type": "suspend"}, stats))
        self.assertEqual(stats["catalogReads"], 9)

    def test_virtual_download_filename_and_deltas(self):
        self.adapted_worker(
            """
            const d=chrome.downloads
            const history=[]
            d.onCreated.addListener(item=>{history.push(item.state); item.state="corrupt"})
            function choose(item,suggest){
                setTimeout(()=>{suggest({filename:"folder/chosen.txt"});suggest({filename:"bad.txt"})},5)
                d.onDeterminingFilename.removeListener(choose)
                return true
            }
            d.onDeterminingFilename.addListener(choose)
            d.onChanged.addListener(delta=>{
                if(delta.filename)history.push(delta.filename.current)
                if(delta.state)history.push([delta.state.previous,delta.state.current])
            })
            d.onErased.addListener(id=>d.search({id},rows=>{
                history.push([id,rows.length])
                chrome.storage.local.set({["history"+id]:history})
            }))
            """,
            ["downloads"],
        )
        stats = {}
        for i in [1, 2]:
            self.assertTrue(lifecycle(self.proc, {"type": "download"}, stats))
            key = f"history{i}"
            self.assertEqual(
                self.state(key)[key][-4:],
                [
                    "in_progress",
                    "/virtual/Downloads/" + ("folder/chosen.txt" if i == 1 else "lab.txt"),
                    ["in_progress", "complete"],
                    [i, 0],
                ],
            )
        self.assertEqual(stats["fixtureState"], "complete")
        self.assertEqual(stats["filenameEvents"], 1)
        self.assertEqual(stats["downloadEvents"], 8)
        self.assertEqual(stats["downloadCalls"], 0)

    def test_virtual_download_stalled_suggestion_and_cancellation(self):
        self.adapted_worker(
            """
            const d=chrome.downloads
            d.onDeterminingFilename.addListener((item,suggest)=>{
                if (item.id===2) {
                    d.cancel(item.id).then(()=>suggest({filename:"late.txt"}))
                } else if (item.id===3) {
                    suggest({filename:"../out.txt"})
                }
                return true
            })
            d.onChanged.addListener(delta=>{
                if (delta.filename) chrome.storage.local.set({["name"+delta.id]:delta.filename.current})
                if (delta.state) chrome.storage.local.set({["state"+delta.id]:delta.state.current})
            })
            """,
            ["downloads"],
        )
        stats = {}
        for i, state in enumerate(["complete", "interrupted", "complete"], 1):
            self.assertTrue(lifecycle(self.proc, {"type": "download"}, stats))
            self.assertEqual(stats["fixtureState"], state)
            result = self.state(f"state{i}")
            self.assertEqual(result[f"state{i}"], state)
            if i == 2:
                self.assertNotIn("name2", result)
            else:
                self.assertEqual(result[f"name{i}"], "/virtual/Downloads/lab.txt")

    def test_virtual_download_controls_and_invalid_requests(self):
        self.adapted_worker(
            """
            const d=chrome.downloads
            const url="data:text/plain,hello"
            const byId=async id=>(await d.search({id}))[0]
            ;(async()=>{
                const errors=await Promise.allSettled([
                    d.download({url:"https://example.com/file"}),
                    d.download({url,filename:"../out.txt"}),
                    d.download({url,filename:"/out.txt"}),
                    d.download({url,filename:"dir\\\\out.txt"}),
                    d.download({url,saveAs:true}),
                ])
                const id=await d.download({url,filename:"test.txt"})
                await d.pause(id)
                const paused=await byId(id)
                const other=await new Promise(resolve=>d.download({url},resolve))
                await d.cancel(other)
                const canceled=await byId(other)
                await d.resume(id)
                await new Promise(resolve=>setTimeout(resolve,30))
                const hits=await d.search({query:["test","-other"],state:"complete",limit:1})
                await d.removeFile(id)
                const removed=await byId(id)
                const erased=await d.erase({id:other})
                const left=await d.search({})
                chrome.storage.local.set({rejected:errors.map(e=>e.status),paused:paused.paused,
                    canceled:canceled.error,bytes:hits[0].bytesReceived,exists:removed.exists,
                    erased,left:left.map(i=>i.id)})
            })().catch(error=>chrome.storage.local.set({rejected:String(error)}))
            """,
            ["downloads"],
        )
        result = self.state("rejected")
        self.assertEqual(result["rejected"], ["rejected"] * 5)
        self.assertEqual(result["bytes"], 5)
        self.assertTrue(result["paused"])
        self.assertFalse(result["exists"])
        self.assertEqual(result["canceled"], "USER_CANCELED")
        self.assertEqual(result["erased"], [2])
        self.assertEqual(result["left"], [1])

    def test_proxy_is_worker_local_and_preserves_the_fixture(self):
        self.adapted_worker(
            """
            const settings = chrome.proxy.settings
            const changes = []
            const note = x => changes.push(x)
            settings.onChange.addListener(note)
            ;(async () => {
                const before = await new Promise(resolve => settings.get({}, resolve))
                const value = {mode:"fixed_servers",rules:{singleProxy:{host:"invalid.example"}}}
                await settings.set({value})
                const current = await settings.get({incognito:false})
                current.value.rules.singleProxy.host = "changed"
                await settings.set({value})
                const again = await settings.get({})
                const failed = await Promise.allSettled([
                    settings.set({value:{mode:"invalid"}}),
                    settings.set({value:{mode:"pac_script"}}),
                    settings.clear({scope:"incognito_session_only"})
                ])
                await new Promise(resolve => settings.clear({}, resolve))
                settings.onChange.removeListener(note)
                await settings.set({value:{mode:"direct"}})
                chrome.storage.local.set({before, again, changes, errors: failed.map(x=>x.status),
                    ready: typeof chrome.proxy.onProxyError.addListener === "function"})
            })()
            """,
            ["proxy"],
        )
        state = self.state("ready")
        self.assertTrue(state["ready"])
        self.assertEqual(state["before"]["value"], {"mode": "system"})
        self.assertEqual(state["again"]["levelOfControl"], "controlled_by_this_extension")
        self.assertEqual(state["again"]["value"]["rules"]["singleProxy"]["host"], "invalid.example")
        self.assertEqual(state["changes"], [state["again"], state["before"]])
        self.assertEqual(state["errors"], ["rejected"] * 3)
        stats = {}
        self.assertTrue(lifecycle(self.proc, {"type": "suspend"}, stats))
        self.assertEqual((stats["proxyReads"], stats["proxyWrites"]), (3, 4))
        self.assertFalse(self.visit("missing"))

    def test_offscreen_page_messages_and_lifetime(self):
        (self.path / "hidden.html").write_text(
            '<body><strong>hidden</strong><script src="page.js"></script>'
        )
        (self.path / "page.js").write_text("""
            chrome.runtime.sendMessage({text:document.querySelector("strong").textContent})
            chrome.runtime.onMessage.addListener((message,sender,reply)=>{
                if (message === "read") reply({
                    text:document.querySelector("strong").textContent,
                    storage:typeof chrome.storage, opener:!!window.opener,
                    tabs:typeof chrome.tabs
                })
            })
        """)
        self.adapted_worker(
            """
            const {offscreen, runtime} = chrome
            runtime.onMessage.addListener((message,sender,reply) => {
                if(message.text) chrome.storage.local.set({fromPage:message.text})
            })
            const url = runtime.getURL("hidden.html?test=1")
            const create = () => offscreen.createDocument({url, reasons:[offscreen.Reason.DOM_PARSER],
                justification:"Read fixture"})
            const contexts = () => runtime.getContexts({
                contextTypes:["OFFSCREEN_DOCUMENT"],documentUrls:[url]})
            ;(async () => {
                const initial = await offscreen.hasDocument()
                const attempts = await Promise.allSettled([create(),create()])
                const open = await offscreen.hasDocument()
                const pages = await contexts()
                const mismatch = await runtime.getContexts({contextTypes:["POPUP"]})
                const reply = await runtime.sendMessage("read")
                await offscreen.closeDocument()
                const closed = await contexts()
                const late = await runtime.sendMessage("read").catch(() => undefined)
                if (late) throw new Error("Discarded page still responded")
                await create()
                const reopened = await contexts()
                await chrome.storage.local.set({initial,open,pages,mismatch,reply,closed,reopened,
                    results:attempts.map(x=>x.status)})
            })().catch(e=>chrome.storage.local.set({results:String(e)}))
            """,
            ["offscreen"],
        )
        state = self.state("results")
        self.assertCountEqual(state["results"], ["fulfilled", "rejected"])
        self.assertFalse(state["initial"])
        self.assertTrue(state["open"])
        self.assertEqual(state["mismatch"], [])
        self.assertEqual(state["closed"], [])
        self.assertEqual(state["pages"][0]["contextType"], "OFFSCREEN_DOCUMENT")
        self.assertNotEqual(state["pages"][0]["documentId"], state["reopened"][0]["documentId"])
        self.assertEqual(state.get("fromPage"), "hidden")
        self.assertEqual(
            state["reply"],
            {"text": "hidden", "storage": "undefined", "tabs": "undefined", "opener": False},
        )
        self.assertEqual(
            self.proc.call({"op": "offscreenActivity"}), {"requests": 3, "opened": 2, "closed": 1}
        )
        self.assertTrue(self.proc.call({"op": "unload"}))

    def test_offscreen_rejects_external_missing_and_invalid_pages(self):
        self.adapted_worker(
            """
            const create = (url, reasons=["DOM_PARSER"]) =>
                chrome.offscreen.createDocument({url, reasons, justification:"Test"})
            Promise.allSettled([
                create("https://example.com/outside.html"),
                create("chrome-extension://" + "b".repeat(32) + "/outside.html"),
                create("missing.html"), create("manifest.json"), create("test.html", []),
                create("test.html", ["INVALID"]), chrome.offscreen.closeDocument()
            ]).then(async results=>chrome.storage.local.set({
                rejected:results.filter(x=>x.status==="rejected").length,
                open:await chrome.offscreen.hasDocument()
            }))
            """,
            ["offscreen"],
        )
        state = self.state("rejected")
        self.assertEqual(state["rejected"], 7)
        self.assertFalse(state["open"])
        self.assertEqual(self.proc.call({"op": "offscreenActivity"})["opened"], 0)

    def test_optional_proxy_and_offscreen_do_not_grant_access(self):
        self.adapted_worker(
            "chrome.storage.local.set({apis:[typeof chrome.proxy,typeof chrome.offscreen]})",
            [],
            optional_permissions=["proxy", "offscreen"],
        )
        self.assertEqual(self.state("apis")["apis"], ["undefined", "undefined"])

    def test_idle_only_when_required(self):
        self.adapted_worker(
            "chrome.storage.local.set({idle: typeof chrome.idle})",
            [],
            optional_permissions=["idle"],
        )
        self.assertEqual(self.state("idle")["idle"], "undefined")

    def test_idle_samples_and_detection_intervals(self):
        self.adapted_worker(
            """
            const {idle,storage} = chrome
            const states = []
            const note = value => {
                states.push(value)
                storage.local.set({states})
                if (states.length===4) idle.onStateChanged.removeListener(note)
            }
            idle.onStateChanged.addListener(note)
            idle.onStateChanged.addListener(note)
            chrome.runtime.onUpdateAvailable.addListener(({version}) => {
                const seconds = Number(version)
                if (seconds) idle.setDetectionInterval(seconds)
                idle.queryState(1, async min => {
                    const max = await idle.queryState(99999)
                    storage.local.set({[version]:[min,max]})
                })
            })
            storage.local.set({constants:idle.IdleState})
        """,
            ["idle"],
        )
        self.assertEqual(
            self.state("constants")["constants"],
            {"ACTIVE": "active", "IDLE": "idle", "LOCKED": "locked"},
        )

        def sample(seconds, locked=False):
            self.assertTrue(
                lifecycle(self.proc, {"type": "idle", "seconds": seconds, "locked": locked})
            )

        def query(interval):
            self.assertTrue(lifecycle(self.proc, {"type": "update", "version": str(interval)}))
            return self.state(str(interval))[str(interval)]

        sample(59)
        sample(60)
        sample(61)
        sample(0, True)
        self.assertEqual(query(1), ["locked", "locked"])
        sample(14)
        self.assertEqual(query(0), ["active", "active"])
        sample(15)
        self.assertEqual(query(99999), ["idle", "active"])
        sample(14400)
        self.assertEqual(query(14400), ["idle", "idle"])
        sample(0)
        stats = {}
        self.assertTrue(lifecycle(self.proc, {"type": "suspend"}, stats))
        self.assertEqual(self.state("states")["states"], ["idle", "locked", "active", "idle"])
        self.assertEqual(stats["idleQueries"], 8)
        self.assertEqual(stats["idleEvents"], 4)
        self.assertTrue(stats["idle"])

    def test_managed_storage_is_read_only_and_reports_policy_diffs(self):
        initial = {"setting": {"list": [1, 2]}, "disabled": False}
        self.adapted_worker(
            """
            const {managed,local,onChanged} = chrome.storage
            const changes = []
            const note = delta => {
                changes.push(delta)
                local.set({changes})
            }
            managed.onChanged.addListener(note)
            const global = (delta, area) => {
                if (area === "managed") local.set({globalDelta:delta})
                if (area === "local" && delta.testLocal) local.set({native:true})
            }
            onChanged.addListener(global)
            chrome.runtime.onUpdateAvailable.addListener(async ({version})=>{
                if (version === "remove") {
                    onChanged.removeListener(global)
                    managed.onChanged.removeListener(note)
                }
                const value = await managed.get("setting")
                if (value.setting) value.setting.list.push(99)
                local.set({[version]: {
                    read: await managed.get(["setting","missing","disabled"]),
                    defaults: await managed.get({disabled:true,missing:"fallback"}),
                    keys: await new Promise(resolve=>managed.getKeys(resolve)),
                    bytes: await managed.getBytesInUse(null),
                }})
            })
            ;(async()=>{
                const results = await Promise.allSettled([
                    managed.set({bad:1}), managed.remove("setting"), managed.clear()
                ])
                const empty = await new Promise(resolve=>managed.get(null, resolve))
                local.set({empty, testLocal:1, errors:results.map(r=>r.reason?.message)})
            })()
        """,
            [],
            policy_snapshots=[initial, initial, {"disabled": True}, {}],
        )
        start = self.state("native")
        self.assertEqual(start["empty"], {})
        self.assertEqual(start["errors"], ["This is a read-only store."] * 3)

        def apply():
            self.assertTrue(lifecycle(self.proc, {"type": "policy"}))

        def read(name):
            self.assertTrue(lifecycle(self.proc, {"type": "update", "version": name}))
            return self.state(name)

        apply()
        apply()
        first = read("first")
        self.assertEqual(first["first"]["read"], initial)
        self.assertEqual(first["first"]["defaults"], {"disabled": False, "missing": "fallback"})
        self.assertEqual(set(first["first"]["keys"]), set(initial))
        self.assertEqual(first["first"]["bytes"], 0)
        self.assertEqual(
            first["changes"], [{key: {"newValue": value} for key, value in initial.items()}]
        )
        apply()
        second = read("remove")
        expected = {
            "setting": {"oldValue": initial["setting"]},
            "disabled": {"oldValue": False, "newValue": True},
        }
        self.assertEqual(second["changes"][-1], expected)
        self.assertEqual(second["globalDelta"], expected)
        apply()
        last = read("last")
        self.assertEqual(last["last"]["read"], {})
        self.assertEqual(last["changes"], second["changes"])
        self.assertEqual(last["globalDelta"], expected)

    def test_worker_cannot_supply_a_managed_policy(self):
        self.adapted_worker(
            """
            chrome.runtime.onUpdateAvailable.addListener(async () => {
                const values = await chrome.storage.managed.get(null)
                await chrome.storage.local.set({values})
            })
        """,
            [],
        )
        self.assertFalse(lifecycle(self.proc, {"type": "policy", "values": {"key": "value"}}))
        self.assertTrue(lifecycle(self.proc, {"type": "update", "version": "2"}))
        self.assertEqual(self.state("values")["values"], {})
