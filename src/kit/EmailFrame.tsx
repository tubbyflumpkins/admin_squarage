/**
 * An email shown as its reader sees it: the HTML in a frame as wide as a phone or a desktop reader, on a quiet
 * ground. The frame is sandboxed with nothing allowed (no script, no form, no link followed), so what is shown
 * can never act. `html` is a whole document; `title` names the frame. Fixed height, the email scrolls inside it.
 */
export default function EmailFrame({ html, title, width = 'desktop' }: { html: string; title: string; width?: 'phone' | 'desktop' }) {
  return (
    <div className="flex justify-center overflow-x-auto rounded-xl bg-gray-50 p-4">
      <iframe
        title={title}
        srcDoc={html}
        sandbox=""
        referrerPolicy="no-referrer"
        data-width={width}
        className="h-[640px] max-w-full shrink-0 rounded-xl border border-gray-200 bg-white"
        style={{ width: width === 'phone' ? 390 : 680 }}
      />
    </div>
  )
}
