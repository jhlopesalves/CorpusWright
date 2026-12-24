// The theme follows the system until the button is used.
const root = document.documentElement,
  themeButton = document.querySelector(".theme");
function showTheme(theme) {
  root.dataset.theme = theme;
  themeButton.setAttribute("aria-pressed", String(theme === "dark"));
}
showTheme(root.dataset.theme);
themeButton.addEventListener("click", () => {
  const theme = root.dataset.theme === "dark" ? "light" : "dark";
  showTheme(theme);
  try {
    localStorage.setItem("theme", theme);
  } catch {
    /* The choice lasts for this visit. */
  }
});

// The package for the visitor's system. Browsers do not tell an Intel Mac from
// Apple silicon, so on a Mac the button leads to the table with both.
const agent = navigator.userAgent,
  touchMac = /Mac/.test(agent) && navigator.maxTouchPoints > 1;
const system =
  /Android|iPhone|iPad|CrOS/.test(agent) || touchMac
    ? null
    : /Windows/.test(agent)
      ? "windows"
      : /Mac/.test(agent)
        ? "mac"
        : /Linux/.test(agent)
          ? "linux"
          : null;
const rows = [...document.querySelectorAll(`tr[data-system="${system}"]`)],
  get = document.getElementById("get");
rows.forEach((row) => row.classList.add("here"));
const detailOf = (row) => `${row.cells[1].textContent}, ${row.cells[2].textContent}`;
if (system && get) {
  const [name, detail] = {
    windows: ["Download for Windows", detailOf(rows[0])],
    mac: ["Download for macOS", "Apple silicon or Intel"],
    linux: ["Download for Ubuntu", detailOf(rows[0])],
  }[system];
  get.querySelector("b").textContent = name;
  get.querySelector("span").textContent = detail;
}
if (rows.length === 1 && get) get.href = rows[0].querySelector("a").href;

// Each picture opens at full size.
const dialog = document.querySelector("dialog"),
  frame = dialog.querySelector("div");
document.querySelectorAll(".shot").forEach((button) =>
  button.addEventListener("click", () => {
    const shown = [...button.querySelectorAll("img")].find((image) => image.offsetParent);
    const large = new Image(shown.width, shown.height);
    large.src = shown.currentSrc || shown.src;
    large.alt = shown.alt;
    large.style.height = "auto";
    large.width = shown.getAttribute("width");
    large.height = shown.getAttribute("height");
    frame.replaceChildren(large);
    dialog.showModal();
  }),
);
dialog.querySelector("button").addEventListener("click", () => dialog.close());
dialog.addEventListener("click", (event) => {
  if (event.target === frame) dialog.close();
});

// The contents mark the section being read; on a small screen they start closed.
document.querySelectorAll(".contents").forEach((contents) => {
  const links = new Map([...contents.querySelectorAll("a")].map((link) => [link.hash.slice(1), link]));
  const watch = new IntersectionObserver(
    (entries) =>
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        links.forEach((link) => link.removeAttribute("aria-current"));
        const link = links.get(entry.target.id);
        link.setAttribute("aria-current", "true");
        if (contents.scrollHeight > contents.clientHeight)
          contents.scrollTo({ top: link.offsetTop - contents.clientHeight / 2 });
      }),
    { rootMargin: "-12% 0px -80% 0px" },
  );
  links.forEach((_, id) => watch.observe(document.getElementById(id)));
  const fold = contents.querySelector("details"),
    small = matchMedia("(max-width: 860px)");
  const set = () => {
    fold.open = !small.matches;
  };
  set();
  small.addEventListener("change", set);
  contents.addEventListener("click", (event) => {
    if (small.matches && event.target.closest("a")) fold.open = false;
  });
});

// The citation in two formats. The button copies the one on screen.
const cite = document.querySelector(".cite"),
  copy = cite?.querySelector("[data-copy]");
const formats = [...(cite?.querySelectorAll("[data-format]") ?? [])],
  record = (name) => document.getElementById(`cite-${name}`);
formats.forEach((button) =>
  button.addEventListener("click", () => {
    formats.forEach((item) => {
      const on = item === button;
      item.setAttribute("aria-pressed", String(on));
      record(item.dataset.format).hidden = !on;
    });
    copy.textContent = "Copy";
  }),
);
copy?.addEventListener("click", async () => {
  const shown = record(formats.find((item) => item.getAttribute("aria-pressed") === "true").dataset.format);
  try {
    await navigator.clipboard.writeText(shown.textContent);
    copy.textContent = "Copied";
  } catch {
    getSelection().selectAllChildren(shown);
  }
});
