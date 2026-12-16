"""Run with Python Playwright and its WebKit and Chromium browsers installed.

Use the real xterm bundle in a phone viewport. No live shell or clipboard access.
"""
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
ASSETS = {
    "/": "public/index.html",
    "/style.css": "public/style.css",
    "/app.js": "public/app.js",
    "/vendor/xterm.js": "node_modules/@xterm/xterm/lib/xterm.js",
    "/vendor/xterm.css": "node_modules/@xterm/xterm/css/xterm.css",
}
INIT = """
window.inputs = [];
window.socket = null;
window.WebSocket = class {
  constructor() { window.socket = this; this.readyState = 1; }
  send(data) {
    const msg = JSON.parse(data);
    if (msg.t === 'i') inputs.push(msg.d);
  }
};
Object.defineProperty(navigator, 'clipboard', {value: {
  readText: () => new Promise((resolve, reject) => {
    window.allowPaste = resolve;
    window.denyPaste = reject;
  })
}});
window.blurs = 0;
window.handledTaps = 0;
document.addEventListener('touchend', e => {
  if (e.target.closest('#keys button, #menu button') && e.defaultPrevented) handledTaps++;
});
document.addEventListener('blur', e => {
  if (e.target.matches('.xterm-helper-textarea')) blurs++;
}, true);
"""

def serve(route):
    path = route.request.url.removeprefix("https://shell.test")
    if path in ASSETS:
        route.fulfill(path=ROOT / ASSETS[path])
    else:
        route.fulfill(json={})

def check(engine):
    browser = engine.launch()
    page = browser.new_page(is_mobile=True, has_touch=True, viewport={"width": 390, "height": 800})
    page.set_default_timeout(4000)
    page.route("**/*", serve)
    page.add_init_script(INIT)
    errors = []
    page.on("pageerror", lambda error: errors.append(error))
    page.goto('https://shell.test/')
    page.wait_for_function("!!window.socket")
    term = page.locator('.xterm-helper-textarea')
    tab = page.locator('#keys [data-k=tab]')
    paste = page.locator('#keys [data-k=paste]')
    def focused():
        return term.evaluate("el => el === document.activeElement")
    page.locator('#term').tap()
    assert focused()
    tab.tap()
    tab.tap()
    assert focused() and page.evaluate("inputs") == ["\t", "\t"]
    assert page.evaluate("handledTaps === 2 && blurs === 0")
    paste.tap()
    page.wait_for_function("!!window.allowPaste")
    assert focused() and page.evaluate("handledTaps === 3 && blurs === 0")
    page.evaluate("allowPaste('hello')")
    page.wait_for_function("inputs.includes('hello')")
    page.keyboard.type('x')
    assert focused() and page.evaluate("blurs === 0")
    assert page.evaluate("inputs") == ["\t", "\t", "hello", "x"]

    # Paste from the terminal's touch-and-hold menu.
    page.dispatch_event('#term', 'touchstart', {
        "touches": [{"identifier": 1, "clientX": 125, "clientY": 200}],
    })
    menu_paste = page.locator('#menu [data-act=paste]')
    menu_paste.wait_for()
    page.dispatch_event('#term', 'touchend', {"touches": []})
    menu_paste.tap()
    page.evaluate("allowPaste('menu')")
    page.wait_for_function("inputs.includes('menu')")
    assert focused() and page.evaluate("handledTaps === 4 && blurs === 0")
    assert page.evaluate("inputs.slice(4)") == ["menu"]

    # Clipboard permission refused. The editor must give focus back to xterm.
    for action in ('send', 'run'):
        paste.tap()
        page.evaluate("denyPaste(new Error('denied'))")
        editor = page.locator('#paste-text')
        editor.wait_for()
        assert editor.evaluate("el => el === document.activeElement")
        editor.fill('edited')
        page.locator('#paste-' + action).tap()
        assert focused() and not editor.is_visible()
    assert page.evaluate("inputs.slice(5)") == ["edited", "edited", "\r"]

    # An intentionally closed keyboard should stay closed.
    page.locator('#panel-btn').tap()
    assert not focused()
    tab.tap()
    assert not focused() and page.evaluate("inputs.slice(8)") == ["\t"]
    page.locator('#kbd-btn').tap()
    assert focused()
    if engine.name == 'chromium':
        # Drag from Tab across the row. Native scrolling must still work.
        page.locator('#keys').evaluate("el => el.scrollLeft = 0")
        rect = tab.bounding_box()
        x, y = rect['x'] + rect['width'] / 2, rect['y'] + rect['height'] / 2
        cdp = page.context.new_cdp_session(page)
        for offset in range(0, 75, 5):
            cdp.send("Input.dispatchTouchEvent", {
                "type": "touchMove" if offset else "touchStart",
                "touchPoints": [{"x": x - offset, "y": y}],
            })
        cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        page.wait_for_function("document.querySelector('#keys').scrollLeft > 0")
        assert focused() and page.evaluate("inputs.length === 9")
    # Delete events can arrive without keydown or as part of the same key.
    page.evaluate("inputs.length = 0")
    term.evaluate("""el => {
        const del = (event, cancelable = true) => el.dispatchEvent(
            new InputEvent(event, {inputType: 'deleteContentBackward', cancelable}));
        del('beforeinput');
        del('beforeinput');
        del('beforeinput', false);
        del('input', false);
        el.dispatchEvent(new KeyboardEvent('keydown', {key: 'Backspace', keyCode: 8, bubbles: true}));
        del('beforeinput');
        el.dispatchEvent(new KeyboardEvent('keyup', {key: 'Backspace', keyCode: 8, bubbles: true}));
        el.dispatchEvent(new InputEvent('beforeinput', {inputType: 'deleteContentBackward', isComposing: true}));
    }""")
    assert page.evaluate('inputs') == ['\x7f'] * 4, page.evaluate('inputs')
    page.keyboard.press('Backspace')
    assert page.evaluate('inputs') == ['\x7f'] * 5
    key = page.locator('#backspace')
    key.tap()
    assert page.evaluate('inputs') == ['\x7f'] * 6
    # Press, hold and release. There must be no extra delete on release.
    key.hover()
    page.mouse.down()
    page.wait_for_function("inputs.length >= 9")
    page.mouse.up()
    count = page.evaluate("inputs.length")
    page.wait_for_timeout(200)
    assert page.evaluate('inputs') == ['\x7f'] * count and focused()
    page.mouse.down()
    page.wait_for_function("n => inputs.length > n", arg=count)
    page.evaluate("window.dispatchEvent(new Event('blur'))")
    count = page.evaluate("inputs.length")
    page.wait_for_timeout(200)
    page.mouse.up()
    assert page.evaluate('inputs.length') == count
    if engine.name == 'chromium':
        rect = key.bounding_box()
        contact = {"x": rect["x"] + rect["width"] / 2, "y": rect["y"] + rect["height"] / 2}
        for end in ("touchEnd", "touchCancel"):
            cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [contact]})
            page.wait_for_function("n => inputs.length > n", arg=count)
            cdp.send("Input.dispatchTouchEvent", {"type": end, "touchPoints": []})
            count = page.evaluate("inputs.length")
            page.wait_for_timeout(200)
            assert page.evaluate("inputs.length") == count and focused()

    # Simulate a shell prompt. Edits stay local until Done or Run.
    page.evaluate("""() => {
        inputs.length = 0;
        socket.onmessage({data: JSON.stringify({t:'o', d:'$ echo demo'})});
    }""")
    page.wait_for_function("document.querySelector('.xterm-rows').textContent.includes('echo demo')")
    page.locator('#edit-btn').tap()
    assert editor.input_value() == 'echo demo', editor.input_value()
    page.locator('#paste-all').tap()
    assert editor.evaluate("el => el.selectionStart === 0 && el.selectionEnd === el.value.length")
    page.keyboard.type('echo changed')
    assert editor.input_value() == 'echo changed' and page.evaluate('inputs.length') == 0
    page.locator('#paste-send').tap()
    assert focused() and page.evaluate('inputs') == ['\x05\x15', 'echo changed']
    assert not errors, errors
    print(engine.name, "passed")
    browser.close()


with sync_playwright() as pw:
    for engine in (pw.webkit, pw.chromium):
        check(engine)
