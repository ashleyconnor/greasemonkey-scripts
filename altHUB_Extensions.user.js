// ==UserScript==
// @name         altHUB Extensions
// @namespace    althub-one-click-cart
// @version      1.2.7
// @license      MIT
// @description  Add one-click cart buttons and release posters to altHUB.
// @match        https://althub.co.za/*
// @run-at       document-idle
// @grant        GM_xmlhttpRequest
// @connect      api.tvmaze.com
// @connect      static.tvmaze.com
// @connect      images.metahub.space
// ==/UserScript==

(() => {
  "use strict";

  const cartAction = ".dropdown-menu > button.addtocart[data-guid]";
  const shortcutClass = "althub-cart-shortcut";

  const cartStatus = document.createElement("div");
  cartStatus.className =
    "toast-container position-fixed bottom-0 end-0 p-3 d-flex flex-column gap-2";
  cartStatus.style.pointerEvents = "none";
  cartStatus.setAttribute("role", "status");
  document.body.append(cartStatus);

  // altHUB attempts to open this modal only after a successful add.
  document.addEventListener(
    "show.bs.modal",
    (event) => {
      if (event.target.id !== "nnCartAddedModal") return;
      event.preventDefault();

      const message = document.createElement("div");
      message.className = "alert alert-success shadow mb-0";
      message.textContent = "Added to cart";
      cartStatus.append(message);
      setTimeout(() => message.remove(), 2500);
    },
    true,
  );

  function addShortcuts() {
    const cartLink = Array.from(document.links).find(
      (link) =>
        /^Cart\b/i.test(link.textContent.trim()) && link.querySelector("svg"),
    );
    const cartIcon =
      cartLink?.querySelector("svg") ??
      document.createElementNS("http://www.w3.org/2000/svg", "svg");
    if (!cartIcon.hasChildNodes()) {
      cartIcon.setAttribute("viewBox", "0 0 24 24");
      cartIcon.setAttribute("fill", "none");
      cartIcon.setAttribute("stroke", "currentColor");
      cartIcon.setAttribute("stroke-width", "2");
      cartIcon.setAttribute("stroke-linecap", "round");
      cartIcon.setAttribute("stroke-linejoin", "round");
      const path = document.createElementNS(cartIcon.namespaceURI, "path");
      path.setAttribute("d", "M4 4h2l2.5 11h10l2-8H7 M10 19v.01 M17 19v.01");
      cartIcon.append(path);
    }

    for (const cartButton of document.querySelectorAll(cartAction)) {
      const group = cartButton.closest(".btn-group");
      if (!group || group.querySelector("." + shortcutClass)) continue;
      const download = group.querySelector(":scope > .btn");
      const downloadIcon = download?.querySelector("svg");
      if (!downloadIcon) continue;

      const shortcut = document.createElement("button");
      shortcut.type = "button";
      shortcut.className = download.className;
      shortcut.classList.add(shortcutClass);
      shortcut.classList.remove("downloadnzb");
      shortcut.title = "Add to cart";
      shortcut.setAttribute("aria-label", "Add to cart");

      const icon = cartIcon.cloneNode(true);
      for (const attribute of ["class", "width", "height"]) {
        if (downloadIcon.hasAttribute(attribute)) {
          icon.setAttribute(attribute, downloadIcon.getAttribute(attribute));
        } else {
          icon.removeAttribute(attribute);
        }
      }
      icon.setAttribute("aria-hidden", "true");
      shortcut.append(icon);
      shortcut.addEventListener("click", (event) => {
        event.stopPropagation();
        group.querySelector(cartAction)?.click();
      });
      download.before(shortcut);

      const menu = cartButton.parentElement;
      const toggle = menu.previousElementSibling;
      if (
        menu.children.length === 1 &&
        toggle?.matches('button[data-bs-toggle="dropdown"]')
      ) {
        toggle.classList.add("d-none");
        download.style.borderStartEndRadius =
          "var(--tblr-btn-border-radius, .25rem)";
        download.style.borderEndEndRadius =
          "var(--tblr-btn-border-radius, .25rem)";
      }
    }
  }

  addShortcuts();
  new MutationObserver(addShortcuts).observe(document.body, {
    childList: true,
    subtree: true,
  });
})();

(() => {
  "use strict";
  if (!location.pathname.startsWith("/details/")) return;

  const metadata = [...document.querySelectorAll(".card-header")]
    .find((header) => header.textContent.trim() === "Metadata")
    ?.closest(".card")
    ?.querySelector(".card-body");
  if (!metadata) return;

  const urls = [...metadata.querySelectorAll("a[href]")].flatMap((link) => {
    const url = new URL(link.href);
    if (url.hostname !== "href.li") return [url];
    try {
      return [new URL(decodeURIComponent(url.search.slice(1)))];
    } catch {
      return [];
    }
  });
  const provider = (host) =>
    urls.find((url) => url.hostname.replace(/^www\./, "") === host);
  const imdb = provider("imdb.com")?.pathname.match(/^\/title\/(tt\d+)/)?.[1];
  const maze = provider("tvmaze.com")?.pathname.match(/^\/shows\/(\d+)/)?.[1];
  const tvdbLink = provider("thetvdb.com");
  const tvdb =
    tvdbLink?.searchParams.get("id") ??
    tvdbLink?.pathname.match(/^\/series\/(\d+)/)?.[1];

  async function showPoster(src, href, source) {
    const blob = await request(src, "blob");
    if (!blob || !/^image\/(jpeg|png|webp|avif|gif)$/i.test(blob.type))
      return false;
    const imageUrl = URL.createObjectURL(blob);
    return new Promise((resolve) => {
      const link = document.createElement("a");
      link.href = href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.style.cssText =
        "float:left;width:min(150px,35%);margin:0 1rem .5rem 0";
      const image = document.createElement("img");
      image.alt = "Cover art from " + source;
      image.referrerPolicy = "no-referrer";
      image.style.cssText =
        "display:block;width:100%;height:auto;border-radius:4px";
      image.addEventListener(
        "error",
        () => {
          URL.revokeObjectURL(imageUrl);
          resolve(false);
        },
        { once: true },
      );
      image.addEventListener(
        "load",
        () => {
          URL.revokeObjectURL(imageUrl);
          metadata.classList.add("clearfix");
          metadata.prepend(link);
          resolve(true);
        },
        { once: true },
      );
      link.append(image);
      image.src = imageUrl;
    });
  }

  function request(url, responseType) {
    return new Promise((resolve) => {
      GM_xmlhttpRequest({
        method: "GET",
        url,
        anonymous: true,
        responseType,
        timeout: 8000,
        onload: (response) =>
          resolve(response.status === 200 ? response.response : null),
        onerror: () => resolve(null),
        ontimeout: () => resolve(null),
      });
    });
  }

  async function renderPoster() {
    if (
      imdb &&
      (await showPoster(
        "https://images.metahub.space/poster/medium/" + imdb + "/img",
        "https://www.imdb.com/title/" + imdb + "/",
        "MetaHub",
      ))
    )
      return;

    const lookups = [];
    if (maze) lookups.push("/shows/" + maze);
    if (/^\d+$/.test(tvdb ?? "")) lookups.push("/lookup/shows?thetvdb=" + tvdb);
    if (imdb) lookups.push("/lookup/shows?imdb=" + imdb);
    for (const path of lookups) {
      const show = await request("https://api.tvmaze.com" + path, "json");
      if (
        show?.image?.medium &&
        (await showPoster(show.image.medium, show.url, "TVmaze"))
      )
        return;
    }
  }

  renderPoster();
})();
