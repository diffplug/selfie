// Selfie's script in a live story's page, which Selfie adds to every `iframe.html` it serves. It only listens: it
// records what the person does to the story, and answers the review page that frames it, and nothing else, about what
// the story shows. It changes nothing in the page, so the story looks and behaves as it does without it.
//
// It runs as it is, so it uses nothing from outside itself. `ui/scripts/generate-live-page.ts` turns it into the text
// the server adds, in `ui/src/shared/live-page.generated.ts`, and what the review page makes of what it says is
// `ui/src/shared/live-story.ts`. See docs/specs/feedback.md -> Live notes.
(() => {
  const PROTOCOL = "selfie-live-story";
  const MAX_TEXT = 120;
  const MAX_STEPS = 10;
  const MAX_ELEMENTS = 8;
  // Far more than a story's own elements, so a huge page can't keep the review page waiting.
  const MAX_SCANNED = 5000;
  const INTERACTIVE = new Set(["button", "link", "checkbox", "radio", "textbox", "combobox", "slider", "switch", "tab", "menuitem", "option", "searchbox", "spinbutton"]);
  const IMPLIED: Readonly<Record<string, string>> = {
    button: "button",
    select: "combobox",
    textarea: "textbox",
    img: "img",
    nav: "navigation",
    main: "main",
    dialog: "dialog",
    ul: "list",
    ol: "list",
    li: "listitem",
    table: "table",
    h1: "heading",
    h2: "heading",
    h3: "heading",
    h4: "heading",
    h5: "heading",
    h6: "heading",
    option: "option",
    summary: "button",
    progress: "progressbar",
  };

  const squeeze = (text: string | null | undefined): string => (text ?? "").slice(0, 50 * MAX_TEXT).replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);

  // By name, since an element of a page the story frames is no `instanceof` this page's own classes.
  const isInput = (element: Element): element is HTMLInputElement => element.localName === "input";
  const isField = (element: Element): element is HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement => ["input", "select", "textarea"].includes(element.localName);
  // The page a frame shows, or null for one of another origin, which this can't read, or for anything else.
  const pageIn = (element: Element | null | undefined): Document | null => (element?.localName === "iframe" ? (element as HTMLIFrameElement).contentDocument : null);

  const roleOf = (element: Element): string | null => {
    const given = element.getAttribute("role")?.trim().split(/\s+/)[0];
    if (given) return squeeze(given);
    const tag = element.localName;
    if (tag === "a") return element.hasAttribute("href") ? "link" : null;
    if (isInput(element)) {
      const { type } = element;
      if (type === "hidden") return null;
      if (type === "checkbox" || type === "radio") return type;
      if (type === "range") return "slider";
      return ["button", "submit", "reset", "image"].includes(type) ? "button" : "textbox";
    }
    return IMPLIED[tag] ?? null;
  };

  const nameOf = (element: Element): string => {
    const labelledBy = element.getAttribute("aria-labelledby");
    const byIds = labelledBy ? labelledBy.split(/\s+/).map((id) => element.ownerDocument.getElementById(id)?.textContent ?? "").join(" ") : "";
    const labels = isField(element) ? [...(element.labels ?? [])].map((label) => label.textContent).join(" ") : "";
    return squeeze(element.getAttribute("aria-label") || byIds || labels || element.getAttribute("alt") || element.getAttribute("title") || element.getAttribute("placeholder") || "");
  };

  const valueOf = (element: Element): string | null => {
    if (isInput(element)) {
      if (element.type === "password") return element.value === "" ? "" : "(hidden)";
      if (element.type === "checkbox" || element.type === "radio") return element.checked ? "checked" : "not checked";
      return squeeze(element.value);
    }
    return isField(element) ? squeeze(element.value) : null;
  };

  const quoted = (value: string) => `"${value.replace(/["\\]/g, "\\$&")}"`;
  const selectorOf = (element: Element): string => {
    const parts: string[] = [];
    let at: Element | null = element;
    while (at !== null && at !== element.ownerDocument.documentElement && parts.length < 4) {
      const here: Element = at;
      if (here.id !== "" && element.ownerDocument.querySelectorAll(`#${CSS.escape(here.id)}`).length === 1) {
        parts.unshift(`#${CSS.escape(here.id)}`);
        break;
      }
      const testId = here.getAttribute("data-testid");
      if (testId !== null && testId !== "") {
        parts.unshift(`[data-testid=${quoted(testId)}]`);
        break;
      }
      const classes = [...here.classList]
        .slice(0, 2)
        .map((name) => `.${CSS.escape(name)}`)
        .join("");
      const parent: Element | null = here.parentElement;
      const alike = parent === null ? [] : [...parent.children].filter((child) => child.localName === here.localName);
      parts.unshift(`${here.localName}${classes}${alike.length > 1 ? `:nth-of-type(${alike.indexOf(here) + 1})` : ""}`);
      at = parent;
    }
    return parts.join(" > ").slice(0, 2 * MAX_TEXT);
  };

  const describe = (element: Element) => ({
    tag: element.localName,
    role: roleOf(element),
    name: nameOf(element),
    text: squeeze((element as Partial<HTMLElement>).innerText ?? element.textContent),
    selector: selectorOf(element),
    value: valueOf(element),
  });

  // What was done to the story, newest last, with typing into one field kept as one step.
  const steps: { did: string; key: string | null; element: ReturnType<typeof describe> }[] = [];
  // The field the last step typed into, held weakly, so the story can let go of it.
  let typedInto: WeakRef<Element> | null = null;
  // The story they were done to, since a running Storybook goes from one to the next in this same page.
  let steppedOn: string | null = null;
  // The last one its URL named, since a story with a router of its own changes that.
  let named: string | null = null;
  const storyId = () => (named = new URLSearchParams(location.search).get("id") ?? named);
  storyId();
  const forgetOthers = () => {
    if (steppedOn === storyId()) return;
    steppedOn = storyId();
    steps.length = 0;
    typedInto = null;
  };
  const record = (did: string, target: Element, key: string | null = null) => {
    forgetOthers();
    const last = steps.at(-1);
    if (did === "typed" && last !== undefined && typedInto?.deref() === target) {
      last.element.value = valueOf(target);
      return;
    }
    typedInto = did === "typed" ? new WeakRef(target) : null;
    steps.push({ did, key, element: describe(target) });
    if (steps.length > MAX_STEPS) steps.shift();
  };
  const elementAt = (target: EventTarget | null): Element | null => ((target as Node | null)?.nodeType === Node.ELEMENT_NODE ? (target as Element) : null);
  const actedOn = (target: EventTarget | null): Element | null => {
    const element = elementAt(target);
    return element?.closest("button, a[href], input, select, textarea, label, summary, [role]") ?? element;
  };
  const listened = new WeakSet<Document>();
  const listenTo = (page: Document) => {
    if (listened.has(page)) return;
    listened.add(page);
    page.addEventListener(
      "click",
      (event) => {
        const target = actedOn(event.target);
        if (target !== null) record("clicked", target);
      },
      true,
    );
    page.addEventListener(
      "input",
      (event) => {
        const target = elementAt(event.target);
        if (target !== null && isField(target)) record("typed", target);
      },
      true,
    );
    page.addEventListener(
      "keydown",
      (event) => {
        if (!["Enter", "Escape", "Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"].includes(event.key)) return;
        const target = actedOn(event.target);
        if (target !== null) record("pressed", target, event.key);
      },
      true,
    );
    // A page the story frames, once it's there, and again each time the frame goes to another.
    page.addEventListener(
      "load",
      (event) => {
        const framed = pageIn(elementAt(event.target));
        if (framed !== null) listenTo(framed);
      },
      true,
    );
  };
  listenTo(document);

  // The story's file, which only the Storybook's index says.
  const index = new URL("index.json", location.href);
  let storyFile: { readonly story: string | null; readonly file: Promise<string | null> } | null = null;
  const fileOfStory = (): Promise<string | null> => {
    const story = storyId();
    if (storyFile?.story === story) return storyFile.file;
    const file = fetch(index)
      .then((response) => (response.ok ? response.json() : null))
      .then((held: { entries?: Record<string, { importPath?: unknown }> } | null) => {
        const importPath = held?.entries?.[story ?? ""]?.importPath;
        return typeof importPath === "string" ? squeeze(importPath) : null;
      })
      .catch(() => null);
    storyFile = { story, file };
    return file;
  };

  // Nothing for the page itself, which is what's hovered or focused when nothing in it is.
  const inPage = (element: Element | null | undefined): Element | null =>
    element == null || element === element.ownerDocument.body || element === element.ownerDocument.documentElement ? null : element;
  // What `find` finds in this page, or if that's a frame, in the page it shows, or the frame itself when that has none.
  const innermost = (find: (page: Document) => Element | null | undefined, page: Document = document): Element | null => {
    const element = inPage(find(page));
    const framed = pageIn(element);
    return framed === null ? element : (innermost(find, framed) ?? element);
  };

  const described = (element: Element | null) => (element === null ? null : describe(element));
  const state = async () => {
    const hovered = described(innermost((page) => [...page.querySelectorAll(":hover")].at(-1)));
    const focused = described(innermost((page) => page.activeElement));
    forgetOthers();
    const did = steps.map((step) => ({ ...step, element: { ...step.element } }));
    return {
      storyFile: await fileOfStory(),
      scroll: { x: Math.round(window.scrollX), y: Math.round(window.scrollY) },
      hovered,
      focused,
      steps: did,
    };
  };

  type Box = { x: number; y: number; width: number; height: number };
  const inBox = (box: Box) => {
    const hasText = (element: Element) => [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim() !== "");
    type Edges = { left: number; top: number; right: number; bottom: number };
    const mostlyIn = ({ left, top, right, bottom }: Edges, box: Box) => {
      if (right <= left || bottom <= top) return false;
      const overlap = Math.max(0, Math.min(right, box.x + box.width) - Math.max(left, box.x)) * Math.max(0, Math.min(bottom, box.y + box.height) - Math.max(top, box.y));
      return overlap * 2 >= (right - left) * (bottom - top);
    };
    // By what's drawn in it too, since a heading is as wide as its column, and a person draws around its words.
    const contentsOf = (element: Element, all: Edges): Edges => {
      const range = element.ownerDocument.createRange();
      range.selectNodeContents(element);
      const drawn = range.getBoundingClientRect();
      return { left: Math.max(all.left, drawn.left), top: Math.max(all.top, drawn.top), right: Math.min(all.right, drawn.right), bottom: Math.min(all.bottom, drawn.bottom) };
    };
    const visible = (element: Element, box: Box) => {
      const all = element.getBoundingClientRect();
      return (mostlyIn(all, box) || mostlyIn(contentsOf(element, all), box)) && getComputedStyle(element).visibility !== "hidden";
    };
    // Mostly inside the box, and something a person would name: a role, its own text, or a picture.
    const inside: Element[] = [];
    let scanned = 0;
    const scan = (page: Document, box: Box) => {
      for (const element of page.body?.querySelectorAll("*") ?? []) {
        if (++scanned > MAX_SCANNED) return;
        if ((element.localName === "svg" || element.closest("svg") === null) && (roleOf(element) !== null || hasText(element) || element.localName === "svg") && visible(element, box)) inside.push(element);
        const framed = pageIn(element);
        if (framed === null) continue;
        // The part of the box over the frame, from the top left of the page it shows.
        const rect = element.getBoundingClientRect();
        const left = rect.left + element.clientLeft;
        const top = rect.top + element.clientTop;
        const x = Math.max(box.x, left);
        const y = Math.max(box.y, top);
        const width = Math.min(box.x + box.width, left + element.clientWidth) - x;
        const height = Math.min(box.y + box.height, top + element.clientHeight) - y;
        if (width > 0 && height > 0) scan(framed, { x: x - left, y: y - top, width, height });
      }
    };
    scan(document, box);
    const interactive = new Set(inside.filter((element) => INTERACTIVE.has(roleOf(element) ?? "")));
    // Worked out going up from each once, since comparing each with every other takes seconds on a big table.
    const inControl = new Set<Element>();
    const holding = new Set<Element>();
    for (const element of inside) {
      for (let at = element.parentElement; at !== null; at = at.parentElement) {
        holding.add(at);
        if (interactive.has(at)) inControl.add(element);
      }
    }
    // A control is named once, whatever's inside it, and anything else is its innermost.
    const named = inside.filter((element) => !inControl.has(element) && (interactive.has(element) || !holding.has(element)));
    return { elements: named.slice(0, MAX_ELEMENTS).map(describe), more: Math.max(0, named.length - MAX_ELEMENTS) };
  };

  const isBox = (box: unknown): box is Box =>
    typeof box === "object" && box !== null && ["x", "y", "width", "height"].every((side) => Number.isFinite((box as Record<string, unknown>)[side]));

  window.addEventListener("message", (event) => {
    const asked = event.data as { protocol?: unknown; id?: unknown; ask?: unknown; box?: unknown } | null;
    // Only the page framing this one, and only in answer, which goes back to it alone.
    if (event.source !== window.parent || event.source === window || event.origin === "null" || asked?.protocol !== PROTOCOL || typeof asked.id !== "number") return;
    const answer = (body: object) => window.parent.postMessage({ protocol: PROTOCOL, id: asked.id, ...body }, event.origin);
    if (asked.ask === "state") void state().then((said) => answer({ state: said }));
    else if (asked.ask === "box" && isBox(asked.box)) answer({ box: inBox(asked.box) });
  });
})();

export {};
