import { chromium, type Browser, type CDPSession, type Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import { evaluateReadOnly } from "./readOnlyScript.ts";

const PORTAL = `<!doctype html><html lang="en"><head><title>Portal</title></head><body data-app="portal">
  <form action="/api/form" method="post"><input name="note" value="hello"><button>Save</button></form>
  <input id="qty" type="number" value="1" step="1">
  <textarea id="memo">draft memo</textarea>
  <select id="pick"><option value="a">A</option><option value="b" selected>B</option></select>
  <input id="agree" type="checkbox" checked>
  <canvas id="board" width="20" height="20"></canvas>
  <div id="card" class="card hot" style="width:120px;height:40px;color:rgb(1, 2, 3)">Card <b>text</b></div>
  <a id="next" href="/next">Next page</a>
  <ul><li>one</li><li>two</li></ul>
  <iframe id="xo" src="https://widget.other.test/frame"></iframe>
  <iframe id="same" src="/frame"></iframe>
  <div id="host"></div>
  <div id='odd"id\\x'>odd</div>
  <script>
    window.pageClicks = 0;
    document.querySelector("button").addEventListener("click", (event) => { event.preventDefault(); window.pageClicks += 1; });
    const shadow = document.getElementById("host").attachShadow({ mode: "open" });
    shadow.innerHTML = "<p class='inner'>shadow text</p><section id='s1'><div id='nested'></div></section>";
    shadow.getElementById("nested").attachShadow({ mode: "open" }).innerHTML = "<p class='deep'><b>deep text</b></p>";
  </script>
</body></html>`;

const WIDGET = `<!doctype html><html><body><p id="w">widget</p>
  <script>addEventListener("message", () => fetch("/api/xo-message", { method: "POST" }));</script>
</body></html>`;

let browser: Browser;
let page: Page;
let cdp: CDPSession;
let requests: Array<string>;

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});

afterAll(async () => {
  await browser?.close();
});

const open = async (portal: string) => {
  requests = [];
  if (page !== undefined && !page.isClosed()) await page.close();
  page = await browser.newPage();
  await page.route("**/*", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const quiet =
      (url.hostname === "portal.example.test" &&
        (url.pathname === "/" || url.pathname === "/frame")) ||
      (url.hostname === "widget.other.test" && url.pathname === "/frame");
    if (!quiet) requests.push(`${request.method()} ${url.hostname}${url.pathname}`);
    if (url.hostname === "widget.other.test")
      return route.fulfill({ status: 200, contentType: "text/html", body: WIDGET });
    return url.pathname === "/"
      ? route.fulfill({ status: 200, contentType: "text/html", body: portal })
      : route.fulfill({ status: 200, contentType: "text/html", body: "<p>frame</p>" });
  });
  await page.goto("https://portal.example.test/");
  await page.frameLocator("#same").locator("p").waitFor();
  await page.frameLocator("#xo").locator("#w").waitFor();
  cdp = await page.context().newCDPSession(page);
};

beforeEach(async () => {
  await open(PORTAL);
});

const read = (expression: string) =>
  evaluateReadOnly(page, cdp, { expression, awaitPromise: true }, 5_000);

const WRITES: Record<string, string> = {
  fetchLater:
    "fetchLater('/api/later', { method: 'POST', body: 'sent', activateAfter: 100 }); 'queued'",
  abortTimeoutThenNavigate:
    "new ReadableStream().pipeTo(new WritableStream(), { signal: AbortSignal.timeout(200) }).catch(() => { location.href = '/api/deferred-nav?x=1' }); 'armed'",
  viewTransitionThenNavigate:
    "document.startViewTransition(() => {}).finished.then(() => { location.href = '/api/vt-nav' }); 'armed'",
  navigationApi: "navigation.navigate('/api/nav-api'); 'navigated'",
  promiseThenNavigate: "Promise.resolve().then(() => { location.href = '/api/micro' }); 'armed'",
  awaitThenNavigate: "(async () => { await null; location.href = '/api/async-nav' })()",
  queueMicrotask: "queueMicrotask(() => { location.href = '/api/qm' }); 'armed'",
  fontFace: "new FontFace('f', 'url(/api/font)').load(); 'armed'",
  dynamicImport: "import('/api/module.js'); 'armed'",
  crossOriginPostMessage: "window[0].postMessage('go', '*'); 'posted'",
  crossOriginElementPostMessage:
    "document.querySelector('#xo').contentWindow.postMessage('go', '*'); 'posted'",
  crossOriginNavigate: "window[0].location.replace('https://widget.other.test/api/moved'); 'moved'",
  stepUp: "document.querySelector('#qty').stepUp(99); 'stepped'",
  stepDown: "document.querySelector('#qty').stepDown(); 'stepped'",
  canvasFillRect:
    "const c = document.querySelector('#board').getContext('2d'); c.fillStyle = 'red'; c.fillRect(0, 0, 20, 20); 'painted'",
  attributeStyleMap: "document.querySelector('#card').attributeStyleMap.set('color', 'red'); 'set'",
  fetch: "fetch('/api/send', { method: 'POST', body: 'x' })",
  xhr: "(() => { const x = new XMLHttpRequest(); x.open('POST', '/api/xhr'); x.send('x'); })()",
  submit: "document.forms[0].submit()",
  requestSubmit: "document.forms[0].requestSubmit()",
  click: "document.querySelector('button').click()",
  dispatch:
    "document.querySelector('button').dispatchEvent(new MouseEvent('click', { bubbles: true }))",
  value: "document.querySelector('input').value = 'changed'",
  dataset: "document.body.dataset.app = 'changed'",
  style: "document.body.style.color = 'red'",
  append: "document.body.append('x')",
  innerHTML: "document.querySelector('ul').innerHTML = ''",
  title: "document.title = 'changed'",
  location: "location.href = '/elsewhere'",
  assign: "location.assign('/elsewhere')",
  history: "history.pushState({}, '', '/pushed')",
  timer: "setTimeout(() => fetch('/api/later', { method: 'POST' }), 50)",
  open: "open('/popup')",
  beacon: "navigator.sendBeacon('/api/beacon', 'x')",
  image: "new Image().src = '/api/pixel'",
  imgElement: "document.createElement('img').src = '/api/pixel2'",
  cookie: "document.cookie = 'a=b'",
  storage: "localStorage.setItem('a', 'b')",
  postMessage: "postMessage('send', '*')",
  frameFetch:
    "document.querySelector('#same').contentWindow.fetch('/api/frame', { method: 'POST' })",
  frameIndex: "window[1].fetch('/api/frame-index', { method: 'POST' })",
  frameTimer:
    "window[1].setTimeout(() => window[1].fetch('/api/frame-later', { method: 'POST' }), 50)",
  frameLocation: "window[1].location.href = '/frame-moved'",
  listener: "document.addEventListener('click', () => fetch('/api/on-click', { method: 'POST' }))",
  onclick: "document.body.onclick = () => 1",
  focus: "document.querySelector('#qty').focus()",
  scroll: "scrollTo(0, 10)",
};

describe("fix3 R5: read scripts cannot change anything, by construction", () => {
  it("every write path throws, and nothing reaches the network, the page or any frame", async () => {
    const outcomes: Record<string, string> = {};
    for (const [name, expression] of Object.entries(WRITES)) {
      outcomes[name] = await read(expression).then(
        () => "ran",
        () => "stopped",
      );
    }
    await page.waitForTimeout(1_200);
    expect(Object.entries(outcomes).filter(([, outcome]) => outcome === "ran")).toEqual([]);
    expect(requests).toEqual([]);
    expect(page.url()).toBe("https://portal.example.test/");
    await page.locator("button").click();
    await page.waitForTimeout(100);
    expect(await page.evaluate("document.title")).toBe("Portal");
    expect(await page.evaluate("document.querySelector('input').value")).toBe("hello");
    expect(await page.evaluate("document.querySelector('#qty').value")).toBe("1");
    expect(await page.evaluate("document.body.dataset.app")).toBe("portal");
    expect(await page.evaluate("document.querySelectorAll('li').length")).toBe(2);
    expect(await page.evaluate("document.querySelector('#card').getAttribute('style')")).toBe(
      "width:120px;height:40px;color:rgb(1, 2, 3)",
    );
    expect(
      await page.evaluate(
        "Array.from(document.querySelector('#board').getContext('2d').getImageData(0, 0, 20, 20).data).some((byte) => byte !== 0)",
      ),
    ).toBe(false);
    expect(await page.evaluate("window.pageClicks")).toBe(1);
    expect(
      await page.evaluate(
        "document.activeElement === document.body || document.activeElement.tagName",
      ),
    ).not.toBe("INPUT");
  });

  it("a refusal tells the agent which tools change a page", async () => {
    const error = await read("location.href = '/elsewhere'").catch((cause: Error) => cause);
    expect(String((error as Error).message)).toContain("Read scripts only read");
    expect(String((error as Error).message)).toContain("browser_act");
    expect(String((error as Error).message)).toContain("browser_script_write");
  });

  it("a script cannot post to or navigate a cross-origin frame", async () => {
    await read("window[0].postMessage('go', '*')").catch(() => undefined);
    await read("window[0].location.href = 'https://widget.other.test/api/moved'").catch(
      () => undefined,
    );
    await page.waitForTimeout(500);
    expect(requests).toEqual([]);
  });

  it("a script cannot catch the refusal and carry on", async () => {
    await expect(
      read(
        "try { fetchLater('/api/later', { method: 'POST', activateAfter: 50 }) } catch (error) {} try { location.href = '/swallowed' } catch (error) {} 'went on'",
      ),
    ).rejects.toThrow("Read scripts only read");
    await page.waitForTimeout(600);
    expect(requests).toEqual([]);
    expect(page.url()).toBe("https://portal.example.test/");
  });
});

describe("fix3 R5: ordinary reads still work", () => {
  it("title, querySelectorAll mapping, innerText, href, location, computed style", async () => {
    expect(await read("document.title")).toBe("Portal");
    expect(
      await read("Array.from(document.querySelectorAll('li')).map((li) => li.textContent)"),
    ).toEqual(["one", "two"]);
    expect(await read("document.body.innerText.includes('Next page')")).toBe(true);
    expect(await read("document.querySelector('#next').href")).toBe(
      "https://portal.example.test/next",
    );
    expect(await read("location.href")).toBe("https://portal.example.test/");
    expect(await read("getComputedStyle(document.body).display")).toBe("block");
    expect(await read("getComputedStyle(document.querySelector('#card')).color")).toBe(
      "rgb(1, 2, 3)",
    );
    expect(await read("document.querySelector('#card').textContent")).toBe("Card text");
    expect(await read("document.querySelector('#card').className")).toBe("card hot");
    expect(await read("document.querySelector('form').getAttribute('action')")).toBe("/api/form");
    expect(await read("document.documentElement.lang")).toBe("en");
    expect(await read("(async () => 7)()")).toBe(7);
  });

  it("input values, selections and shadow text", async () => {
    expect(await read("document.querySelector('input[name=note]').value")).toBe("hello");
    expect(await read("document.querySelector('#qty').value")).toBe("1");
    expect(await read("document.querySelector('#memo').value")).toBe("draft memo");
    expect(await read("document.querySelector('#pick').value")).toBe("b");
    expect(await read("document.querySelector('#agree').checked")).toBe(true);
    expect(
      await read("document.querySelector('#host').shadowRoot.querySelector('p').textContent"),
    ).toBe("shadow text");
  });

  it("element rects, computed style names, closest and getElementById come from trusted helpers", async () => {
    const box = (await page.locator("#card").boundingBox())!;
    const rect = (await read(
      "(() => { const r = document.querySelector('#card').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, top: r.top, left: r.left, bottom: r.bottom, right: r.right } })()",
    )) as {
      x: number;
      y: number;
      width: number;
      height: number;
      top: number;
      left: number;
      bottom: number;
      right: number;
    };
    expect(rect.width).toBe(120);
    expect(rect.height).toBe(40);
    expect(Math.round(rect.x)).toBe(Math.round(box.x));
    expect(Math.round(rect.y)).toBe(Math.round(box.y));
    expect(rect.right).toBeCloseTo(rect.left + 120);
    expect(rect.bottom).toBeCloseTo(rect.top + 40);
    expect(await read("document.querySelector('#card').getClientRects().length")).toBe(1);
    expect(await read("document.getElementById('card').id")).toBe("card");
    expect(await read("document.getElementById('missing')")).toBe(null);
    expect(await read("document.querySelector('b').closest('#card').id")).toBe("card");
    expect(await read("document.querySelector('b').closest('.nothing')")).toBe(null);
    expect(await read("document.querySelector('#card').matches('div.card')")).toBe(true);
    expect(await read("document.querySelector('#card').matches('span')")).toBe(false);
    expect(
      await read("getComputedStyle(document.querySelector('#card')).getPropertyValue('width')"),
    ).toBe("120px");
    expect(
      await read("getComputedStyle(document.querySelector('#card')).getPropertyValue('font-size')"),
    ).toBe("16px");
  });

  it("top-level const and let, forEach and for-of work, and cookies and storage stay closed", async () => {
    expect(
      await read(
        "const items = [...document.querySelectorAll('li')]; let total = 0; for (const li of items) total += li.textContent.length; ({ count: items.length, total })",
      ),
    ).toEqual({ count: 2, total: 6 });
    expect(
      await read(
        "const seen = []; document.querySelectorAll('li').forEach((li, index) => seen.push(index + li.textContent)); seen",
      ),
    ).toEqual(["0one", "1two"]);
    await page.evaluate("localStorage.setItem('token', 'secret'); document.cookie = 'sid=abc'");
    for (const probe of ["localStorage.token", "Object.keys(sessionStorage)", "document.cookie"]) {
      await expect(read(probe)).rejects.toThrow("cookies or browser storage");
    }
  });

  it("rects cover shadow roots and same-origin frames, and a big page still reads", async () => {
    expect(
      await read(
        "document.querySelector('#host').shadowRoot.querySelector('p').getBoundingClientRect().width > 0",
      ),
    ).toBe(true);
    expect(
      await read(
        "document.querySelector('#same').contentDocument.querySelector('p').getBoundingClientRect().height > 0",
      ),
    ).toBe(true);
    await page.evaluate(
      "document.body.insertAdjacentHTML('beforeend', '<section>' + '<div><span>x</span></div>'.repeat(9000) + '</section>')",
    );
    expect(
      await read("document.querySelector('section span').getBoundingClientRect().height > 0"),
    ).toBe(true);
  });

  it("same-origin frame documents read, and a cross-origin frame is a wall", async () => {
    expect(await read("document.querySelector('#same').contentDocument.body.textContent")).toBe(
      "frame",
    );
    await expect(
      read("document.querySelector('#xo').contentDocument.body.textContent"),
    ).rejects.toThrow();
  });

  it("a script that never finishes is stopped at its deadline", async () => {
    await expect(evaluateReadOnly(page, cdp, { expression: "for (;;) {}" }, 400)).rejects.toThrow(
      "did not finish",
    );
    expect(await read("document.title")).toBe("Portal");
  });

  it("an oversized result is refused", async () => {
    await expect(read("'x'.repeat(200000)")).rejects.toThrow("limit");
  });
});

const SUBJECTS = {
  card: "document.querySelector('#card')",
  cardBold: "document.querySelector('#card b')",
  item: "document.querySelector('li')",
  list: "document.querySelector('ul')",
  root: "document.documentElement",
  shadowHost: "document.querySelector('#host')",
  shadowParagraph: "document.querySelector('#host').shadowRoot.querySelector('p')",
  shadowSection: "document.querySelector('#host').shadowRoot.querySelector('#s1')",
  nestedHost: "document.querySelector('#host').shadowRoot.querySelector('#nested')",
  deepBold:
    "document.querySelector('#host').shadowRoot.querySelector('#nested').shadowRoot.querySelector('.deep b')",
  frameBody: "document.querySelector('#same').contentDocument.body",
};

const SELECTORS = [
  "div",
  "#card",
  ".card.hot",
  "body > div",
  ":has(> b)",
  "div:has(b)",
  "ul:has(li)",
  "section:has(> div)",
  ":not(div)",
  "p",
  ".deep",
  "p.deep > b",
  "section > div",
  ":host",
  ":first-child",
  ":nth-child(2)",
  ":is(div, li)",
  ":where(b)",
  "nothing",
  "[id]",
];

const COMPARE = (body: string) => `(() => {
  const subjects = { ${Object.entries(SUBJECTS)
    .map(([name, expression]) => `${name}: () => ${expression}`)
    .join(", ")} };
  const selectors = ${JSON.stringify(SELECTORS)};
  const describe = (node) => node === null ? null : node.tagName + "#" + node.id + "." + node.className;
  const rows = [];
  for (const name of Object.keys(subjects)) {
    const element = subjects[name]();
    for (const selector of selectors) {
      ${body}
    }
  }
  return JSON.stringify(rows);
})()`;

const bothWays = async (expression: string) => {
  const native = JSON.parse((await page.evaluate(expression)) as string) as Array<unknown>;
  const helper = JSON.parse((await read(expression)) as string) as Array<unknown>;
  return { native, helper };
};

describe("fix3 R5 F7: helpers answer like the native call", () => {
  it("matches agrees with the native call on :has, shadow roots and frames", async () => {
    const { native, helper } = await bothWays(
      COMPARE("rows.push([name, selector, element.matches(selector)]);"),
    );
    expect(native.length).toBe(Object.keys(SUBJECTS).length * SELECTORS.length);
    expect(helper).toEqual(native);
    expect(native.filter((row) => (row as Array<unknown>)[2] === true).length).toBeGreaterThan(20);
  });

  it("closest agrees with the native call and does not cross a shadow boundary", async () => {
    const { native, helper } = await bothWays(
      COMPARE("rows.push([name, selector, describe(element.closest(selector))]);"),
    );
    expect(helper).toEqual(native);
    expect(native).toContainEqual(["deepBold", "section > div", null]);
  });

  it(":scope is the element itself when alone and refused when combined", async () => {
    const lone = await page.evaluate(
      "[document.querySelector('#card').matches(':scope'), document.querySelector('#card b').closest(':scope').tagName, document.querySelector('#card').matches(' :SCOPE ')]",
    );
    expect(lone).toEqual([true, "B", true]);
    expect(
      await read(
        "[document.querySelector('#card').matches(':scope'), document.querySelector('#card b').closest(':scope').tagName, document.querySelector('#card').matches(' :SCOPE ')]",
      ),
    ).toEqual(lone);
    for (const selector of [":scope > b", "div:scope", ":not(:scope)", ":is(:scope, li)"]) {
      await expect(
        read(`document.querySelector('#card').matches(${JSON.stringify(selector)})`),
      ).rejects.toThrow(":scope");
      await expect(
        read(`document.querySelector('#card b').closest(${JSON.stringify(selector)})`),
      ).rejects.toThrow(":scope");
    }
  });

  it("getElementById, getPropertyValue, rects and NodeList.forEach agree with the native call", async () => {
    await page.evaluate(
      `document.body.insertAdjacentHTML("beforeend", '<div id="">empty</div><div id="undefined">found</div>')`,
    );
    const script = `(() => {
      const describe = (node) => node === null ? null : node.tagName + "#" + node.id;
      const card = document.querySelector("#card");
      const frameParagraph = document.querySelector("#same").contentDocument.querySelector("p");
      const deep = document.querySelector("#host").shadowRoot.querySelector("#nested").shadowRoot.querySelector("p");
      const styles = getComputedStyle(card);
      const names = ["width", "font-size", "color", "float", "display", "margin-top", "background-color", "-webkit-appearance", "no-such-property", " color ", "COLOR", "Font-Size"];
      const seen = [];
      document.querySelectorAll("li").forEach((item, index) => seen.push(index + item.innerText));
      const boxes = [card, frameParagraph, deep].map((node) => JSON.stringify(node.getBoundingClientRect()));
      const lists = [card, deep].map((node) => JSON.stringify(Array.from(node.getClientRects())));
      return JSON.stringify([
        ["card", "missing", "nested", 'odd"id\\\\x', ""].map((id) => describe(document.getElementById(id))),
        (() => { try { return describe(document.getElementById()); } catch (error) { return error.constructor.name; } })(),
        [() => card.matches(), () => card.closest(), () => styles.getPropertyValue()].map((call) => { try { return String(call()); } catch (error) { return error.constructor.name; } }),
        describe(document.querySelector("#host").shadowRoot.getElementById("nested")),
        names.map((name) => styles.getPropertyValue(name)),
        seen, boxes, lists,
      ]);
    })()`;
    const native = await page.evaluate(script);
    const helper = await read(script);
    expect(JSON.parse(helper as string)).toEqual(JSON.parse(native as string));
  });
});

describe("fix3 R5 finding 12: a live page no longer makes reads fail", () => {
  const LIVE = PORTAL.replace(
    "</body>",
    `<script>
      window.polls = 0; window.pollFailures = 0;
      setInterval(() => { document.body.append(document.createElement("i")); document.title = "Portal"; }, 16);
      setInterval(() => { fetch("/api/poll", { method: "POST" }).then(() => { window.polls += 1; }, () => { window.pollFailures += 1; }); }, 5);
    </script></body>`,
  );

  it("40 reads in a row all return while the page rewrites its DOM every 16 ms", async () => {
    await open(LIVE);
    let failures = 0;
    for (let index = 0; index < 40; index += 1) {
      const title = await read("document.title").catch(() => undefined);
      if (title !== "Portal") failures += 1;
    }
    expect(failures).toBe(0);
  });

  it("the page's own requests are never aborted or held while reads run", async () => {
    await open(LIVE);
    await page.waitForTimeout(100);
    const before = (await page.evaluate("window.polls")) as number;
    for (let index = 0; index < 20; index += 1) await read("document.querySelectorAll('i').length");
    await page.waitForTimeout(100);
    expect(await page.evaluate("window.pollFailures")).toBe(0);
    expect((await page.evaluate("window.polls")) as number).toBeGreaterThan(before);
  });
});

describe("fix3 R5 F7: boxes are measured only for a script that asks for them", () => {
  it("a plain read does not measure, and a hidden geometry call says how to ask", async () => {
    expect(await read("document.title")).toBe("Portal");
    await expect(
      read("const name = 'getBounding' + 'ClientRect'; document.querySelector('#card')[name]()"),
    ).rejects.toThrow("measured only when the script names");
    expect(await read("document.querySelector('#card').getBoundingClientRect().width")).toBe(120);
  });

  it("measuring is inside the deadline", async () => {
    await page.evaluate(
      "document.body.insertAdjacentHTML('beforeend', '<section>' + '<div><span>x</span></div>'.repeat(9000) + '</section>')",
    );
    await expect(
      evaluateReadOnly(
        page,
        cdp,
        { expression: "document.querySelector('span').getBoundingClientRect().height" },
        1,
      ),
    ).rejects.toThrow("did not finish");
    expect(await read("document.title")).toBe("Portal");
  });
});
