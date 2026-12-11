/** Five independent, site-scoped workloads. The page below checks their effects without Chrome APIs. */
import type { ModManifest } from "@bark/protocol"

const host = "mods.localhost"

// A single printable ASCII headline in a one-page PDF. Offsets and lengths are bytes for ASCII.
const exportHeadline = String.raw`
const text = document.querySelector("h1").textContent.replace(/[^ -~]/g, "?").replace(/[()\\]/g, "\\$&")
const stream = "BT /F 18 Tf 48 720 Td (" + text + ") Tj ET\n"
const parts = [
  "<< /Type /Catalog /Pages 2 0 R >>",
  "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
  "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F 4 0 R >> >> /Contents 5 0 R >>",
  "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  "<< /Length " + stream.length + " >>\nstream\n" + stream + "endstream"
]
let pdf = "%PDF-1.4\n"
let table = "xref\n0 6\n0000000000 65535 f \n"
parts.forEach((part, i) => {
  table += String(pdf.length).padStart(10, "0") + " 00000 n \n"
  pdf += (i+1) + " 0 obj\n" + part + "\nendobj\n"
})
pdf += table + "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n" + pdf.length + "\n%%EOF\n"
const link = document.createElement("a")
link.textContent = "Export headline"
link.download = "headline.pdf"
link.href = URL.createObjectURL(new Blob([pdf], {type:"application/pdf"}))
document.body.prepend(link)
`

const warn = `
for (const link of document.links) {
  if (link.hostname !== "flagged.invalid") continue
  link.prepend("Warning · ")
  link.addEventListener("click", event => event.preventDefault())
}`

const files = `
for (const row of document.querySelectorAll("[data-file]")) {
  if (!row.dataset.file.toLowerCase().endsWith(".docx")) continue
  const link = document.createElement("a")
  link.textContent = "Save a local copy"
  link.download = row.dataset.file
  link.href = row.dataset.source
  row.append(link)
}`

const batch = String.raw`
const files = new Set([...document.links]
  .filter(a => a.origin === location.origin && /\.(zip|mp4)$/i.test(a.pathname))
  .map(a => a.href))
const list = document.createElement("textarea")
list.setAttribute("aria-label", "Download queue")
list.value = [...files].join("\n")
document.body.append(list)
`

export const workloads: ReadonlyArray<ModManifest> = [
	{ manifestVersion: 1, id: "bench.pdf", name: "Export headline", content: { host, js: exportHeadline } },
	{ manifestVersion: 1, id: "bench.warning", name: "Flag listed links", content: { host, js: warn } },
	{ manifestVersion: 1, id: "bench.files", name: "Add a DOCX download link", content: { host, js: files } },
	{ manifestVersion: 1, id: "bench.queue", name: "Collect download links", content: { host, js: batch } },
	{
		manifestVersion: 1,
		id: "bench.ads",
		name: "Hide sponsored slots",
		content: { host, css: ".sponsored {display:none!important}" },
	},
]

/**
 * The fixture reports the five observable outcomes, plus whether the ad image arrived.
 * A run-specific title prevents an old document's result being attributed to a new navigation.
 */
export const modFixture = (run: number) => `<!doctype html>
<meta charset="utf-8"><title>Loading</title>
<h1>Local report ${run}</h1>
<a id="risk" href="https://flagged.invalid/">Listed</a>
<a id="safe" href="https://unflagged.invalid/">Ordinary</a>
<div data-file="Budget.DOCX" data-source="/budget.docx">Budget</div>
<div data-file="Photo.jpeg" data-source="/photo.jpeg">Photo</div>
<a href="/one.zip">Archive</a><a href="/one.zip">Duplicate</a><a href="/two.MP4?v=1">Movie</a>
<img class="sponsored" src="/icon/${run}.svg" width="32" height="32">
<article>${Array.from({ length: 200 }, (_, i) => `<p><a href="/news/${i}">Article ${i}</a></p>`).join("")}</article>
<script>
const blocked = link => !link.dispatchEvent(new Event("click", {bubbles:true, cancelable:true}))
async function check() {
  const ad = document.querySelector("img")
  const risk = document.getElementById("risk")
  const safe = document.getElementById("safe")
  const pdf = document.querySelector('a[download="headline.pdf"]')
  const word = document.querySelector('[data-file="Budget.DOCX"] a[download]')
  const queue = document.querySelector('textarea[aria-label="Download queue"]')
  const bytes = pdf ? await (await fetch(pdf.href)).text() : ""
  const offset = Number(bytes.split("startxref\\n")[1]?.split("\\n")[0])
  const results = [
    bytes.startsWith("%PDF-") && bytes.includes("(" + document.querySelector("h1").textContent + ") Tj") && bytes.slice(offset).startsWith("xref") && bytes.endsWith("%%EOF\\n"),
    blocked(risk) && risk.textContent.includes("Warning") && !blocked(safe) && safe.textContent === "Ordinary",
    word?.download === "Budget.DOCX" && word.pathname === "/budget.docx" && !document.querySelector('[data-file="Photo.jpeg"] a'),
    queue?.value === location.origin + "/one.zip\\n" + location.origin + "/two.MP4?v=1",
    getComputedStyle(ad).display === "none" && document.querySelector("article").offsetHeight > 0
  ]
  document.title = "mods-${run}-" + results.map(Number).join("") + "-" + Number(ad.naturalWidth > 0)
}
// Allow asynchronous frame injection to settle. This delay is outside the first-paint measurement.
window.addEventListener("load", () => setTimeout(check, 150))
</script>`
