//! What assistive technology is told about each part. The host works out the role, name and
//! states the DOM and ARIA give a part on the web (`Semantics.ts`) and sends them as attributes.
//! This hands them to Rune, whose accessibility tree is what VoiceOver reads.
use super::contract::cls;
use super::contract::rows as forms;
use super::{HashMap, Id, Item, fields, rows};
use rune::{El, LiveRegion};

/// ARIA's roles that Rune knows, as the `'static` names it takes. Any other role is a plain box.
const ROLES: &[&str] = &[
    "alert",
    "alertdialog",
    "article",
    "banner",
    "button",
    "checkbox",
    "combobox",
    "complementary",
    "contentinfo",
    "dialog",
    "document",
    "figure",
    "form",
    "group",
    "heading",
    "img",
    "link",
    "list",
    "listbox",
    "listitem",
    "log",
    "main",
    "menu",
    "menubar",
    "menuitem",
    "menuitemcheckbox",
    "menuitemradio",
    "meter",
    "navigation",
    "note",
    "option",
    "progressbar",
    "radio",
    "radiogroup",
    "region",
    "search",
    "searchbox",
    "separator",
    "slider",
    "status",
    "switch",
    "tab",
    "tablist",
    "tabpanel",
    "timer",
    "toolbar",
    "tooltip",
    "tree",
    "treeitem",
];

/// Roles whose items say where they are in their set: "3 of 12".
const ITEMS: &[&str] = &[
    "listitem",
    "menuitem",
    "menuitemcheckbox",
    "menuitemradio",
    "option",
    "radio",
    "tab",
    "treeitem",
];

/// The role the host sent, if Rune has it.
pub(super) fn role(item: &Item) -> Option<&'static str> {
    let name = item.attrs.get("role")?;
    ROLES.iter().copied().find(|known| known == name)
}

/// The role of a part that takes a press. One with no role of its own is a button only when it
/// is one in HTML: a box that listens for clicks (a scrim, a sheet that keeps presses off the
/// scrim behind it) is no control, and a reader must not be told it is.
pub(super) fn control(item: &Item) -> &'static str {
    let has = |name: &str| item.attrs.contains_key(name);
    role(item).unwrap_or(if has("switch") {
        "switch"
    } else if has("toggle") {
        "checkbox"
    } else if item.tag == "button" || has("option") || has("widgetButton") {
        "button"
    } else {
        "none"
    })
}

/// How many of `children` are items of a set, for [`placed`].
pub(super) fn set_size(parent: &Item, nodes: &HashMap<Id, Item>) -> usize {
    if role(parent).is_none() {
        return 0;
    }
    let shown = |id: &&Id| nodes.get(id).is_some_and(in_set);
    parent.children.iter().filter(shown).count()
}

fn in_set(node: &Item) -> bool {
    !node.attrs.contains_key("hidden") && role(node).is_some_and(|role| ITEMS.contains(&role))
}

/// An item of a set says its place in it. `seen` counts the items before it. What is inside a
/// picture is the picture's own, as the children of an `img` role are presentational.
pub(super) fn placed(
    el: El,
    parent: &Item,
    node: &Item,
    seen: &std::cell::Cell<usize>,
    size: usize,
) -> El {
    if role(parent) == Some("img") {
        return el.a11y_hidden();
    }
    if size == 0 || !in_set(node) {
        return el;
    }
    seen.set(seen.get() + 1);
    el.position_in_set(seen.get(), size)
}

/// `meter`, "now min max": a slider's or a progress bar's number between its ends.
fn meter(value: &str) -> Option<[f64; 3]> {
    rows::attr::<f64, 3>(forms::METER, Some(value)).map(|row| row.all())
}

/// How a part is drawn, which decides what Rune would make of it with no role.
#[derive(Clone, Copy, Default)]
pub(super) struct Kind {
    /// A box with no content and no press of its own.
    pub plain: bool,
    /// It takes a press or draws a picture, which Rune reads as a button or an image.
    pub container: bool,
    /// A text field, whose kind is its editor's.
    pub field: bool,
    /// It is in a surface's document, whose host has AppKit speak what a live part comes to say
    /// (`Host.ts`): a reader that has never asked for the surface's tree hears it too. The tree
    /// keeps quiet about it, or one that has asked would hear it twice.
    pub spoken: bool,
}

/// Gives `el` what the host said of `item`. A plain box with no role and nothing to scroll
/// leaves the tree and its children join its parent, as a `div` does on the web. Every part
/// has a key, so Rune would keep each as a group.
pub(super) fn describe(mut el: El, item: &Item, kind: Kind) -> El {
    let Kind { plain, container, field, spoken } = kind;
    let attr = |name: &str| {
        item.attrs
            .get(name)
            .map(String::as_str)
            .filter(|v| !v.is_empty())
    };
    let has = |name: &str| item.attrs.contains_key(name);
    let scrolls = has("scroll") || item.class(cls::TAB_SCROLL);
    match role(item) {
        // A field's kind comes from its editor. Only a search field says more.
        Some(name) if field && name != "searchbox" => {}
        // Rune reads a group that draws a picture as an image and one that takes a press as a
        // button, either of which hides what is in it.
        Some("group") if container => el = el.role("region"),
        Some(name) => el = el.role(name),
        None if plain && !scrolls && !has("progress") && !has("range") => el = el.role("none"),
        None => {}
    }
    // `status`, `log` and `alert` are live by their role alone.
    if spoken && matches!(role(item), Some("status" | "log" | "alert")) {
        el = el.live_region(LiveRegion::Off)
    }
    // `row`: a list item named for its first control, which keeps `label` to itself.
    if let Some(label) = attr("label").or_else(|| attr("row")) {
        el = el.label(label)
    }
    if let Some(key) = attr("labelledBy") {
        el = el.labelled_by(key)
    }
    if let Some(words) = attr("describe") {
        el = el.description(words)
    }
    if let Some(key) = attr("describedBy") {
        el = el.described_by(key)
    }
    if let Some(keys) = attr("keys") {
        el = el.shortcut_hint(keys)
    }
    if let Some(key) = attr("active") {
        el = el.active_descendant(key)
    }
    if let Some(level) = attr("level").and_then(|v| v.parse().ok()) {
        el = el.level(level)
    }
    if let Some([now, min, max]) = attr("meter").and_then(meter) {
        el = el.range_value(now, min, max)
    } else if !has("waiting")
        && let Some(now) = attr("progress").and_then(|v| v.parse().ok())
    {
        // A bar given no numbers says how full it is drawn, which is a share of a hundred.
        el = el.range_value(now, 0., 100.)
    }
    if let Some(words) = attr("valueText") {
        el = el.a11y_value(words)
    }
    for state in attr("aria").unwrap_or_default().split(' ') {
        el = match state {
            "hidden" => el.a11y_hidden(),
            "checked" => el.checked(true),
            "unchecked" => el.checked(false),
            "mixed" => el.checked_mixed(),
            "selected" => el.focus_selected(true),
            "expanded" => el.expanded(true),
            "collapsed" => el.expanded(false),
            "busy" => el.busy(true),
            "invalid" => el.invalid(true),
            "readonly" => el.read_only(true),
            "polite" if !spoken => el.live_region(LiveRegion::Polite),
            "assertive" if !spoken => el.live_region(LiveRegion::Assertive),
            "quiet" => el.live_region(LiveRegion::Off),
            // `aria-disabled` dims a control for a reader and leaves it in the Tab order.
            "dimmed" => {
                let stop = fields::tab_stop(&item.tag, attr("tabindex"), has("option"));
                el.disabled(true).focusable(stop.is_some())
            }
            _ => el,
        };
    }
    el
}

#[cfg(test)]
mod tests {
    use super::super::{Patch, Tree, view};
    use rune::{Env, Runtime};
    use serde_json::{Value, json};

    /// The tree Rune tells a reader, in the JSON the checks here read.
    fn said(rt: &Runtime<Tree>) -> Value {
        serde_json::from_str(&rt.accessibility_json().to_string()).unwrap()
    }

    fn tree(parts: Value) -> Value {
        let mut tree = Tree::default();
        tree.apply(Patch {
            put: serde_json::from_value(parts).unwrap(),
            drop: vec![],
        });
        let mut rt = Runtime::new(tree, view, (320., 240.), Env::new(false, 2.));
        rt.frame(1. / 60.);
        said(&rt)
    }

    // Every node a reader meets, in order: "role name [states]".
    fn outline(node: &Value, out: &mut Vec<String>) {
        if node["key"].is_string() {
            let mut line = node["role"].as_str().unwrap_or_default().to_owned();
            for part in ["name", "value", "description", "shortcut"] {
                if let Some(words) = node[part].as_str() {
                    line += &format!(" {part}={words}");
                }
            }
            for part in ["level", "position", "setSize"] {
                if let Some(number) = node[part].as_u64() {
                    line += &format!(" {part}={number}");
                }
            }
            if let Some(range) = node["range"].as_array() {
                line += &format!(" range={}/{}/{}", range[0], range[1], range[2]);
            }
            if let Some(states) = node["states"].as_array() {
                let states: Vec<_> = states.iter().filter_map(Value::as_str).collect();
                line += &format!(" [{}]", states.join(","));
            }
            out.push(line);
        }
        for child in node["children"].as_array().into_iter().flatten() {
            outline(child, out)
        }
    }

    fn read(parts: Value) -> Vec<String> {
        let mut out = Vec::new();
        outline(&tree(parts), &mut out);
        out
    }

    #[test]
    fn a_box_that_only_listens_for_clicks_is_no_button_and_a_sheet_is_a_dialog() {
        let lines = read(json!([
            {"id":0,"tag":"root","attrs":{},"children":[1,2]},
            {"id":1,"tag":"div","children":[],"attrs":{"events":"click","width":"100","height":"100"}},
            {"id":2,"tag":"div","children":[3,5],"attrs":{"events":"click","tabindex":"-1",
                "role":"dialog","label":"Settings","width":"100","height":"100"}},
            {"id":3,"tag":"h2","children":[4],"attrs":{"role":"heading","level":"2"}},
            {"id":4,"tag":"text","text":"General","attrs":{},"children":[]},
            {"id":5,"tag":"button","children":[],"attrs":{"role":"button","label":"Close",
                "events":"click","width":"20","height":"20"}},
        ]));
        assert_eq!(
            lines,
            [
                "dialog name=Settings",
                "heading name=General level=2",
                "label name=General",
                "button name=Close",
            ]
        );
    }

    #[test]
    fn plain_boxes_leave_the_tree_and_hidden_parts_take_their_words_with_them() {
        let lines = read(json!([
            {"id":0,"tag":"root","attrs":{},"children":[1]},
            {"id":1,"tag":"div","children":[2],"attrs":{}},
            {"id":2,"tag":"div","children":[3,5],"attrs":{}},
            {"id":3,"tag":"span","children":[4],"attrs":{}},
            {"id":4,"tag":"text","text":"Zoom","attrs":{},"children":[]},
            {"id":5,"tag":"span","children":[6],"attrs":{"aria":"hidden"}},
            {"id":6,"tag":"text","text":"110%","attrs":{},"children":[]},
        ]));
        assert_eq!(lines, ["label name=Zoom"]);
    }

    #[test]
    fn states_values_and_shortcuts_reach_the_tree() {
        let button = |id: u64, more: Value| {
            let mut attrs = json!({"role":"button","events":"click","width":"20","height":"20"});
            attrs.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            json!({"id":id,"tag":"button","children":[],"attrs":attrs})
        };
        let lines = read(json!([
            {"id":0,"tag":"root","attrs":{},"children":[1,2,3,4,5,6,7]},
            button(1, json!({"label":"New Tab","keys":"⌘T","describe":"⌘T"})),
            button(2, json!({"label":"Work","aria":"collapsed"})),
            button(3, json!({"label":"Pin","aria":"checked"})),
            button(4, json!({"label":"Import","aria":"dimmed"})),
            button(5, json!({"role":"switch","label":"Show sidebar","aria":"unchecked"})),
            button(6, json!({"role":"tab","label":"General","aria":"selected"})),
            {"id":7,"tag":"div","children":[],"attrs":{"role":"progressbar","label":"Import progress",
                "meter":"3 0 12","valueText":"3 of 12","width":"100","height":"4"}},
        ]));
        assert_eq!(
            lines,
            [
                "button name=New Tab description=⌘T shortcut=⌘T",
                "button name=Work [collapsed]",
                "button name=Pin [checked]",
                "button name=Import [disabled]",
                "switch name=Show sidebar [unchecked]",
                "tab name=General [selected]",
                "progress-indicator name=Import progress value=3 of 12 range=3.0/0.0/12.0",
            ]
        );
    }

    #[test]
    fn items_of_a_list_say_their_place_and_a_live_part_announces() {
        let row = |id: u64, text: u64, more: Value| {
            let mut attrs = json!({"role":"listitem"});
            attrs.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            json!({"id":id,"tag":"li","children":[text],"attrs":attrs})
        };
        let word = |id: u64, text: &str| json!({"id":id,"tag":"text","text":text,"attrs":{},"children":[]});
        let lines = read(json!([
            {"id":0,"tag":"root","attrs":{},"children":[1,9]},
            {"id":1,"tag":"ul","children":[2,4,6],"attrs":{"role":"list","label":"Themes"}},
            row(2, 3, json!({})), word(3, "Dawn"),
            row(4, 5, json!({"hidden":"1"})), word(5, "Gone"),
            row(6, 7, json!({})), word(7, "Dusk"),
            {"id":9,"tag":"span","children":[10],"attrs":{"role":"status","aria":"polite"}},
            word(10, "2 of 7"),
        ]));
        assert_eq!(
            lines,
            [
                "list name=Themes setSize=2",
                "list-item position=1",
                "label name=Dawn",
                "list-item position=2",
                "label name=Dusk",
                "status name=2 of 7 [live-polite]",
                "label name=2 of 7",
            ]
        );
    }

    #[test]
    fn a_surface_leaves_its_live_parts_to_the_host_to_speak() {
        let mut tree = Tree { surface: 7, ..Tree::default() };
        tree.apply(Patch {
            put: serde_json::from_value(json!([
                {"id":0,"tag":"root","attrs":{},"children":[1,3]},
                {"id":1,"tag":"span","children":[2],"attrs":{"role":"status","aria":"polite"}},
                {"id":2,"tag":"text","text":"2 of 7","attrs":{},"children":[]},
                {"id":3,"tag":"p","children":[4],"attrs":{"role":"alert"}},
                {"id":4,"tag":"text","text":"Could not send","attrs":{},"children":[]},
            ]))
            .unwrap(),
            drop: vec![],
        });
        let mut rt = Runtime::new(tree, view, (320., 240.), Env::new(false, 2.));
        rt.frame(1. / 60.);
        let mut lines = Vec::new();
        outline(&said(&rt), &mut lines);
        assert_eq!(
            lines,
            [
                "status name=2 of 7",
                "label name=2 of 7",
                "alert name=Could not send",
                "label name=Could not send",
            ]
        );
    }

    #[test]
    fn a_picture_keeps_its_parts_to_itself_and_a_painted_group_does_not_become_one() {
        let word = |id: u64, text: &str| json!({"id":id,"tag":"text","text":text,"attrs":{},"children":[]});
        let lines = read(json!([
            {"id":0,"tag":"root","attrs":{},"children":[1,4,7]},
            {"id":1,"tag":"div","children":[2],"attrs":{"role":"img","label":"Preview of Dawn",
                "width":"100","height":"60"}},
            {"id":2,"tag":"span","children":[3],"attrs":{}}, word(3, "Aa"),
            // The colour pad draws its own pixels, which Rune would read as one image.
            {"id":4,"tag":"div","children":[5],"attrs":{"role":"group","label":"Colors",
                "class":"te-pad","width":"100","height":"60"}},
            {"id":5,"tag":"button","children":[],"attrs":{"role":"button","label":"Colour 1",
                "events":"click","width":"20","height":"20"}},
            // A sheet takes presses to keep them off the scrim, and is still a group of its parts.
            {"id":7,"tag":"div","children":[8],"attrs":{"role":"group","label":"Appearance",
                "events":"click","width":"100","height":"60"}},
            {"id":8,"tag":"button","children":[],"attrs":{"role":"radio","label":"Dark",
                "aria":"checked","events":"click","width":"20","height":"20"}},
        ]));
        assert_eq!(
            lines,
            [
                "image name=Preview of Dawn",
                "region name=Colors",
                "button name=Colour 1",
                "region name=Appearance",
                "radio-button name=Dark position=1 setSize=1 [checked]",
            ]
        );
    }

    #[test]
    fn a_row_of_controls_is_named_for_the_first_and_not_for_all_of_them() {
        let button = |id: u64, label: &str| {
            json!({"id":id,"tag":"button","children":[],"attrs":{"role":"button","label":label,
                "events":"click","width":"20","height":"20"}})
        };
        let lines = read(json!([
            {"id":0,"tag":"root","attrs":{},"children":[1]},
            {"id":1,"tag":"ul","children":[2],"attrs":{"role":"list"}},
            {"id":2,"tag":"li","children":[3,4],"attrs":{"role":"listitem","row":"Inbox"}},
            button(3, "Inbox"),
            button(4, "Close Inbox"),
        ]));
        assert_eq!(
            lines,
            [
                "list setSize=1",
                "list-item name=Inbox position=1",
                "button name=Inbox",
                "button name=Close Inbox",
            ]
        );
    }

    #[test]
    fn nothing_in_an_inert_part_is_read_or_takes_focus() {
        let button = |id: u64, label: &str| {
            json!({"id":id,"tag":"button","children":[],"attrs":{"role":"button","label":label,
                "events":"click","width":"20","height":"20"}})
        };
        let mut tree = Tree::default();
        tree.apply(Patch {
            put: serde_json::from_value(json!([
                {"id":0,"tag":"root","attrs":{},"children":[1,3]},
                {"id":1,"tag":"div","children":[2],"attrs":{"inert":"1","aria":"hidden"}},
                button(2, "Behind the sheet"),
                button(3, "Close"),
            ]))
            .unwrap(),
            drop: vec![],
        });
        let mut rt = Runtime::new(tree, view, (320., 240.), Env::new(false, 2.));
        rt.frame(1. / 60.);
        let read = |rt: &mut Runtime<Tree>| {
            let mut lines = Vec::new();
            outline(&said(rt), &mut lines);
            lines
        };
        assert_eq!(read(&mut rt), ["button name=Close"]);
        // Tab goes to the one control left, and stays on it.
        for _ in 0..2 {
            rt.key(rune::KeyEvent {
                key: rune::Key::Tab,
                mods: rune::Mods::default(),
            });
            rt.frame(1. / 60.);
            assert_eq!(read(&mut rt), ["button name=Close [focused]"]);
        }
    }

    #[test]
    fn a_slider_steps_for_a_reader_as_it_does_for_the_arrow_keys() {
        let mut tree = Tree::default();
        tree.apply(Patch {
            put: serde_json::from_value(json!([
                {"id":0,"tag":"root","attrs":{},"children":[1]},
                {"id":1,"tag":"input","children":[],"attrs":{"role":"slider","label":"Window opacity",
                    "range":"60","min":"40","step":"5","meter":"60 40 100","valueText":"60%",
                    "width":"180","height":"20"}},
            ]))
            .unwrap(),
            drop: vec![],
        });
        let mut rt = Runtime::new(tree, view, (320., 240.), Env::new(false, 2.));
        rt.frame(1. / 60.);
        let mut lines = Vec::new();
        outline(&said(&rt), &mut lines);
        assert_eq!(lines, ["slider name=Window opacity value=60% range=60.0/40.0/100.0"]);
        assert!(rt.accessibility_action("1", rune::rune_a11y::Action::Increment, None));
        rt.frame(1. / 60.);
        assert!(rt.accessibility_action("1", rune::rune_a11y::Action::Decrement, None));
        rt.frame(1. / 60.);
        assert_eq!(*rt.state.values.borrow(), ["input 1 65", "input 1 55"]);
    }
}
