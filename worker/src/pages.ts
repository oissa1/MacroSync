import { escapeHtml } from "./http";

const GITHUB_URL = "https://github.com/oissa1/macro-sync";
const MCP_ENDPOINT_URL = "https://macros.omarissa.dev/mcp";

interface PageOptions {
  title: string;
  description: string;
  activePath: "/" | "/support" | "/privacy";
  body: string;
  script?: string;
}

export function parseValidSupportUrl(raw?: string): string | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

const SHARED_STYLES = `
:root {
  --bg: #f6f8f4;
  --surface: #ffffff;
  --surface-tint: #eaf1e6;
  --surface-dark: #121212;
  --surface-dark-elevated: #1c1c1e;
  --surface-dark-control: #26262a;
  --surface-dark-tint: #1a2b16;
  --ink: #121a10;
  --ink-muted: #485645;
  --ink-on-dark: #f2f2f2;
  --ink-on-dark-muted: #a1a1aa;
  --accent: #3b762c;
  --accent-hover: #2f6022;
  --accent-bright: #86d96b;
  --border: #d8e2d3;
  --border-dark: rgba(242, 242, 242, 0.12);
  --font-sans: "Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  --font-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
  --text-heading: clamp(1.5rem, 2.6vw, 2rem);
  --text-body: 1rem;
  --text-sm: 0.875rem;
  --radius-md: 12px;
  --radius-lg: 20px;
  --ease: cubic-bezier(0.22, 1, 0.36, 1);
}

*, *::before, *::after {
  box-sizing: border-box;
}

html {
  scroll-behavior: smooth;
  -webkit-text-size-adjust: 100%;
}

body {
  margin: 0;
  font-family: var(--font-sans);
  font-size: var(--text-body);
  line-height: 1.6;
  color: var(--ink);
  background-color: var(--bg);
  background-image: radial-gradient(70% 420px at 50% 0%, rgba(88, 148, 59, 0.16), rgba(52, 96, 40, 0.05) 48%, transparent 78%);
  background-repeat: no-repeat;
  overflow-x: hidden;
}

img {
  display: block;
  max-width: 100%;
}

a {
  color: var(--accent);
  text-decoration-thickness: 1.5px;
  text-underline-offset: 3px;
  transition: color 180ms var(--ease);
}

a:hover,
a:focus-visible {
  color: var(--accent-hover);
}

:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 3px;
}

.wrap {
  width: min(1040px, 100% - 32px);
  margin-inline: auto;
}

.wrap-narrow {
  width: min(740px, 100% - 32px);
  margin-inline: auto;
}

/* Header */
.site-header {
  position: sticky;
  top: 0;
  z-index: 40;
  border-bottom: 1px solid transparent;
  transition: background-color 200ms var(--ease), border-color 200ms var(--ease);
}

.site-header.is-scrolled {
  background-color: rgba(246, 248, 244, 0.9);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  border-bottom-color: var(--border);
}

.nav-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-height: 68px;
}

.brand-link {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  text-decoration: none;
  color: var(--ink);
  font-size: 1.125rem;
  font-weight: 800;
  letter-spacing: -0.025em;
  flex-shrink: 0;
}

.brand-link:hover,
.brand-link:focus-visible {
  color: var(--ink);
}

.brand-icon {
  width: 30px;
  height: 30px;
  border-radius: 8px;
}

.nav-links {
  display: flex;
  align-items: center;
  gap: 22px;
  list-style: none;
  margin: 0;
  padding: 0;
}

.nav-links a {
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--ink-muted);
  text-decoration: none;
  white-space: nowrap;
}

.nav-links a:hover,
.nav-links a:focus-visible,
.nav-links a[aria-current="page"] {
  color: var(--ink);
}

/* Hero */
.hero {
  padding: clamp(40px, 6.5vw, 76px) 0 clamp(40px, 5.5vw, 68px);
  text-align: center;
}

.hero h1 {
  margin: 0 auto;
  max-width: 16ch;
  font-size: clamp(2.5rem, 6.4vw, 4.6rem);
  font-weight: 800;
  line-height: 1.02;
  letter-spacing: -0.035em;
  color: var(--ink);
}

.hero-sub {
  margin: 22px auto 0;
  max-width: 52ch;
  font-size: var(--text-body);
  color: var(--ink-muted);
}

.hero-actions {
  margin-top: 30px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 16px 24px;
}

.btn-primary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 14px 24px;
  border-radius: var(--radius-md);
  border: 1px solid transparent;
  background-color: var(--accent);
  color: #ffffff;
  font-family: var(--font-sans);
  font-size: var(--text-body);
  font-weight: 700;
  text-decoration: none;
  cursor: pointer;
  transition: background-color 180ms var(--ease), transform 180ms var(--ease);
}

.btn-primary:hover,
.btn-primary:focus-visible {
  background-color: var(--accent-hover);
  color: #ffffff;
  transform: translateY(-1px);
}

.btn-primary:active {
  transform: translateY(0);
}

.link-secondary {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: var(--text-body);
  font-weight: 600;
  color: var(--ink);
  text-decoration: none;
  padding: 10px 4px;
  border-bottom: 1.5px solid var(--border);
  transition: color 180ms var(--ease), border-color 180ms var(--ease);
}

.link-secondary:hover,
.link-secondary:focus-visible {
  color: var(--accent);
  border-bottom-color: var(--accent);
}

.hero-meta {
  margin: 18px auto 0;
  font-size: var(--text-sm);
  color: var(--ink-muted);
}

.hero-tip-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--ink-muted);
  font-weight: 600;
  text-decoration: none;
  border-bottom: 1px solid transparent;
  transition: color 0.16s ease, border-color 0.16s ease;
}

.hero-tip-link:hover,
.hero-tip-link:focus-visible {
  color: var(--accent);
  border-bottom-color: currentColor;
}

/* Sections */
.section {
  padding: clamp(44px, 6vw, 76px) 0;
}

.section h2 {
  margin: 0 0 12px;
  font-size: var(--text-heading);
  font-weight: 800;
  line-height: 1.15;
  letter-spacing: -0.025em;
  color: var(--ink);
}

.section-intro {
  margin: 0 0 28px;
  max-width: 60ch;
  color: var(--ink-muted);
}

/* Dark MCP Stage */
.mcp-stage {
  background-color: var(--surface-dark);
  color: var(--ink-on-dark);
  border-radius: var(--radius-lg);
  padding: clamp(24px, 4vw, 44px);
}

.mcp-stage h2 {
  color: var(--ink-on-dark);
}

.mcp-stage .section-intro {
  color: var(--ink-on-dark-muted);
}

.endpoint-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 10px 10px 18px;
  background-color: var(--surface-dark-elevated);
  border: 1px solid var(--border-dark);
  border-radius: var(--radius-md);
}

.endpoint-url {
  font-family: var(--font-mono);
  font-size: var(--text-body);
  font-weight: 500;
  color: var(--accent-bright);
  overflow-wrap: anywhere;
  user-select: all;
}

.btn-copy {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  flex-shrink: 0;
  min-width: 96px;
  padding: 10px 16px;
  border-radius: 9px;
  border: 1px solid rgba(134, 217, 107, 0.35);
  background-color: var(--surface-dark-tint);
  color: var(--ink-on-dark);
  font-family: var(--font-sans);
  font-size: var(--text-sm);
  font-weight: 700;
  cursor: pointer;
  transition: background-color 160ms var(--ease), border-color 160ms var(--ease), color 160ms var(--ease);
}

.btn-copy:hover,
.btn-copy:focus-visible {
  background-color: rgba(134, 217, 107, 0.22);
  border-color: var(--accent-bright);
}

.btn-copy.is-copied {
  background-color: var(--accent-bright);
  border-color: var(--accent-bright);
  color: var(--surface-dark);
}

/* Segmented Tabs inside MCP Stage */
.client-tabs {
  margin-top: 28px;
}

.tab-list {
  display: inline-grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  padding: 4px;
  border-radius: 11px;
  background-color: var(--surface-dark-control);
  border: 1px solid var(--border-dark);
  width: min(360px, 100%);
}

.tab-btn {
  appearance: none;
  border: 0;
  border-radius: 8px;
  padding: 9px 14px;
  background: transparent;
  color: var(--ink-on-dark-muted);
  font-family: var(--font-sans);
  font-size: var(--text-sm);
  font-weight: 700;
  cursor: pointer;
  transition: background-color 160ms var(--ease), color 160ms var(--ease);
}

.tab-btn:hover {
  color: var(--ink-on-dark);
}

.tab-btn[aria-selected="true"] {
  background-color: var(--accent);
  color: #ffffff;
}

.tab-panel {
  margin-top: 18px;
}

.tab-panel[hidden] {
  display: none;
}

.setup-steps {
  margin: 0;
  padding-left: 20px;
  display: grid;
  gap: 8px;
  max-width: 64ch;
  color: var(--ink-on-dark);
}

.setup-steps li {
  padding-left: 4px;
}

.setup-steps code,
.faq-body code,
.prose code {
  font-family: var(--font-mono);
  font-size: 0.9em;
  padding: 2px 6px;
  border-radius: 5px;
}

.setup-steps code {
  background-color: var(--surface-dark-tint);
  color: var(--accent-bright);
}

.faq-body code,
.prose code {
  background-color: var(--surface-tint);
  color: var(--ink);
}

/* 4-Node Flow */
.flow-grid {
  display: grid;
  grid-template-columns: 1fr auto 1fr auto 1fr auto 1fr;
  align-items: stretch;
  gap: 12px;
}

.flow-node {
  padding: 22px 20px;
  background-color: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  transition: border-color 180ms var(--ease), transform 180ms var(--ease);
}

.flow-node:hover {
  border-color: var(--accent);
  transform: translateY(-2px);
}

.flow-node h3 {
  margin: 0 0 8px;
  font-size: var(--text-body);
  font-weight: 700;
  color: var(--ink);
}

.flow-node p {
  margin: 0;
  font-size: var(--text-body);
  color: var(--ink-muted);
}

.flow-arrow {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--accent);
}

.flow-arrow svg {
  width: 22px;
  height: 22px;
}

/* FAQ Accordion */
.faq-list {
  border-top: 1px solid var(--border);
}

.faq-item {
  border-bottom: 1px solid var(--border);
}

.faq-item summary {
  list-style: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 20px 0;
  font-size: var(--text-body);
  font-weight: 700;
  color: var(--ink);
  cursor: pointer;
  transition: color 160ms var(--ease);
}

.faq-item summary::-webkit-details-marker {
  display: none;
}

.faq-item summary:hover {
  color: var(--accent);
}

.faq-chevron {
  flex-shrink: 0;
  width: 20px;
  height: 20px;
  color: var(--ink-muted);
  transition: transform 200ms var(--ease), color 160ms var(--ease);
}

.faq-item[open] .faq-chevron {
  transform: rotate(180deg);
  color: var(--accent);
}

.faq-body {
  padding: 0 0 22px;
  max-width: 65ch;
  color: var(--ink-muted);
}

.faq-body p {
  margin: 0;
}

.faq-body p + p {
  margin-top: 12px;
}

/* Subpages (Support & Privacy) */
.page-head {
  padding: clamp(44px, 7vw, 80px) 0 28px;
}

.page-head h1 {
  margin: 0;
  font-size: clamp(2.1rem, 4.8vw, 3.25rem);
  font-weight: 800;
  line-height: 1.08;
  letter-spacing: -0.03em;
  color: var(--ink);
}

.page-head p {
  margin: 16px 0 0;
  max-width: 60ch;
  color: var(--ink-muted);
}

.prose {
  padding: 8px 0 clamp(48px, 7vw, 84px);
}

.prose h2 {
  margin: 32px 0 10px;
  font-size: var(--text-heading);
  font-weight: 800;
  letter-spacing: -0.02em;
  color: var(--ink);
}

.prose p {
  margin: 0 0 16px;
  max-width: 65ch;
  color: var(--ink-muted);
}

.support-panel {
  margin: 28px 0 0;
  padding: clamp(24px, 4vw, 36px);
  background-color: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
}

.support-panel h2 {
  margin: 0 0 10px;
  font-size: var(--text-heading);
  font-weight: 800;
  letter-spacing: -0.02em;
  color: var(--ink);
}

.support-panel p {
  margin: 0 0 22px;
  max-width: 58ch;
  color: var(--ink-muted);
}

.support-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 14px 22px;
}

.support-note {
  margin: 18px 0 0;
  font-size: var(--text-sm);
  color: var(--ink-muted);
}

/* Footer */
.site-footer {
  margin-top: 24px;
  border-top: 1px solid var(--border);
  padding: 32px 0 44px;
}

.footer-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 14px 24px;
}

.footer-links {
  display: flex;
  flex-wrap: wrap;
  gap: 18px;
  list-style: none;
  margin: 0;
  padding: 0;
}

.footer-links a {
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--ink-muted);
  text-decoration: none;
}

.footer-links a:hover,
.footer-links a:focus-visible {
  color: var(--ink);
}

.footer-copy {
  font-size: var(--text-sm);
  color: var(--ink-muted);
}

.disclaimer {
  margin: 18px 0 0;
  max-width: 72ch;
  font-size: var(--text-sm);
  color: var(--ink-muted);
}

/* Responsive */
@media (max-width: 860px) {
  .flow-grid {
    grid-template-columns: 1fr;
    gap: 10px;
  }

  .flow-arrow svg {
    transform: rotate(90deg);
  }
}

@media (max-width: 600px) {
  .nav-links {
    gap: 14px;
  }

  .endpoint-bar {
    flex-direction: column;
    align-items: stretch;
    padding: 14px;
  }

  .btn-copy {
    width: 100%;
  }

  .hero-actions {
    flex-direction: column;
  }

  .hero-actions .btn-primary {
    width: 100%;
  }
}

@media (prefers-reduced-motion: reduce) {
  html {
    scroll-behavior: auto;
  }

  *, *::before, *::after {
    transition-duration: 0.01ms !important;
    animation-duration: 0.01ms !important;
  }
}
`;

function renderHeader(activePath: "/" | "/support" | "/privacy"): string {
  const prefix = activePath === "/" ? "" : "/";
  const navItems = [
    { href: `${prefix}#setup`, label: "Setup", current: false },
    { href: `${prefix}#faq`, label: "FAQ", current: false },
    { href: "/support", label: "Tip Jar", current: activePath === "/support" },
    { href: GITHUB_URL, label: "GitHub", current: false, external: true },
  ];

  const linksHtml = navItems
    .map((item) => {
      const attrs = [
        `href="${item.href}"`,
        item.current ? `aria-current="page"` : "",
        item.external ? `target="_blank" rel="noopener noreferrer"` : "",
      ]
        .filter(Boolean)
        .join(" ");
      return `<li><a ${attrs}>${item.label}</a></li>`;
    })
    .join("");

  return `<header class="site-header" id="site-header">
  <div class="wrap nav-bar">
    <a class="brand-link" href="/">
      <img class="brand-icon" src="/icon-192.png" alt="MacroSync" width="30" height="30">
      <span>MacroSync</span>
    </a>
    <nav aria-label="Primary">
      <ul class="nav-links">${linksHtml}</ul>
    </nav>
  </div>
</header>`;
}

function renderFooter(): string {
  return `<footer class="site-footer">
  <div class="wrap">
    <div class="footer-row">
      <ul class="footer-links">
        <li><a href="${GITHUB_URL}" target="_blank" rel="noopener noreferrer">GitHub</a></li>
        <li><a href="/support">Tip Jar</a></li>
        <li><a href="/privacy">Privacy Policy</a></li>
      </ul>
      <span class="footer-copy">Open source under the MIT License</span>
    </div>
    <p class="disclaimer">MacroSync is an independent, unofficial companion app and is not affiliated with, endorsed by, or connected to MacroFactor or Stronger By Science Technologies LLC.</p>
  </div>
</footer>`;
}

function renderPageShell(options: PageOptions): Response {
  const scrollScript = `
(function() {
  var header = document.getElementById("site-header");
  if (!header) return;
  function onScroll() {
    header.classList.toggle("is-scrolled", window.scrollY > 10);
  }
  onScroll();
  window.addEventListener("scroll", onScroll, { passive: true });
})();
`;

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(options.title)}</title>
  <meta name="description" content="${escapeHtml(options.description)}">
  <link rel="icon" type="image/png" href="/favicon.png">
  <link rel="apple-touch-icon" href="/icon-192.png">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap" rel="stylesheet">
  <style>${SHARED_STYLES}</style>
</head>
<body>
  ${renderHeader(options.activePath)}
  <main>${options.body}</main>
  ${renderFooter()}
  <script>${scrollScript}${options.script ?? ""}</script>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

const ARROW_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="M9 8l-4 4 4 4"/><path d="M15 8l4 4-4 4"/></svg>`;

const CHEVRON_SVG = `<svg class="faq-chevron" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 8l5 5 5-5"/></svg>`;

const DOWNLOAD_SVG = `<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 3v10"/><path d="M6 9l4 4 4-4"/><path d="M4 16h12"/></svg>`;

const LANDING_SCRIPT = `
(function() {
  var copyBtn = document.getElementById("copy-mcp-btn");
  var endpointEl = document.getElementById("mcp-endpoint-url");
  if (copyBtn && endpointEl) {
    var timerId = null;
    copyBtn.addEventListener("click", function() {
      var text = endpointEl.textContent || "${MCP_ENDPOINT_URL}";
      function markCopied() {
        copyBtn.textContent = "Copied!";
        copyBtn.classList.add("is-copied");
        if (timerId) window.clearTimeout(timerId);
        timerId = window.setTimeout(function() {
          copyBtn.textContent = "Copy";
          copyBtn.classList.remove("is-copied");
        }, 2000);
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(markCopied).catch(function() {
          window.prompt("Copy the MCP endpoint URL:", text);
        });
      } else {
        window.prompt("Copy the MCP endpoint URL:", text);
      }
    });
  }

  var tabs = Array.prototype.slice.call(document.querySelectorAll('[role="tab"]'));
  var panels = Array.prototype.slice.call(document.querySelectorAll('[role="tabpanel"]'));
  function activateTab(tab) {
    tabs.forEach(function(t) {
      var selected = t === tab;
      t.setAttribute("aria-selected", selected ? "true" : "false");
      t.setAttribute("tabindex", selected ? "0" : "-1");
    });
    var targetId = tab.getAttribute("aria-controls");
    panels.forEach(function(panel) {
      panel.hidden = panel.id !== targetId;
    });
  }
  tabs.forEach(function(tab, idx) {
    tab.addEventListener("click", function() {
      activateTab(tab);
    });
    tab.addEventListener("keydown", function(ev) {
      if (ev.key === "ArrowRight") {
        ev.preventDefault();
        var next = tabs[(idx + 1) % tabs.length];
        activateTab(next);
        next.focus();
      } else if (ev.key === "ArrowLeft") {
        ev.preventDefault();
        var prev = tabs[(idx - 1 + tabs.length) % tabs.length];
        activateTab(prev);
        prev.focus();
      }
    });
  });
})();
`;

export function renderLandingPage(): Response {
  const body = `
<section class="hero">
  <div class="wrap">
    <h1>Your MacroFactor data, live in your AI.</h1>
    <p class="hero-sub">Bridge MacroFactor, Android Health Connect, and Gemini, Claude, or ChatGPT to check targets and log food by chat.</p>
    <div class="hero-actions">
      <a class="btn-primary" href="/MacroSync.apk">
        ${DOWNLOAD_SVG}
        <span>Download Android App (.apk)</span>
      </a>
      <a class="link-secondary" href="${GITHUB_URL}" target="_blank" rel="noopener noreferrer">View on GitHub</a>
    </div>
    <p class="hero-meta"><a class="hero-tip-link" href="/support">&hearts; Support this project</a></p>
  </div>
</section>

<section class="section" id="setup">
  <div class="wrap">
    <div class="mcp-stage">
      <h2>Connect your AI assistant</h2>
      <p class="section-intro">Add this hosted MCP server URL to your assistant and sign in with the same Google account you use in the MacroSync Android app.</p>
      <div class="endpoint-bar">
        <span class="endpoint-url" id="mcp-endpoint-url">${MCP_ENDPOINT_URL}</span>
        <button class="btn-copy" id="copy-mcp-btn" type="button" aria-live="polite">Copy</button>
      </div>
      <div class="client-tabs">
        <div class="tab-list" role="tablist" aria-label="AI assistant setup guides">
          <button class="tab-btn" id="tab-gemini" role="tab" type="button" aria-selected="true" aria-controls="panel-gemini" tabindex="0">Gemini</button>
          <button class="tab-btn" id="tab-claude" role="tab" type="button" aria-selected="false" aria-controls="panel-claude" tabindex="-1">Claude</button>
          <button class="tab-btn" id="tab-chatgpt" role="tab" type="button" aria-selected="false" aria-controls="panel-chatgpt" tabindex="-1">ChatGPT</button>
        </div>
        <div class="tab-panel" id="panel-gemini" role="tabpanel" aria-labelledby="tab-gemini">
          <ol class="setup-steps">
            <li>Open Gemini and go to <strong>Settings &rarr; Connected Apps &rarr; Custom Apps (MCP)</strong>.</li>
            <li>Paste <code>${MCP_ENDPOINT_URL}</code> as the server URL and save.</li>
            <li>Complete the Google Sign-In prompt using the same account signed into MacroSync on Android.</li>
          </ol>
        </div>
        <div class="tab-panel" id="panel-claude" role="tabpanel" aria-labelledby="tab-claude" hidden>
          <ol class="setup-steps">
            <li>Open Claude and go to <strong>Settings &rarr; Connectors &rarr; Add custom connector</strong>.</li>
            <li>Enter <code>${MCP_ENDPOINT_URL}</code> as the remote MCP server URL.</li>
            <li>Click <strong>Connect</strong> and authorize with the same Google account you use in MacroSync.</li>
          </ol>
        </div>
        <div class="tab-panel" id="panel-chatgpt" role="tabpanel" aria-labelledby="tab-chatgpt" hidden>
          <ol class="setup-steps">
            <li>Open ChatGPT and go to <strong>Settings &rarr; Connectors</strong> (with Developer Mode enabled).</li>
            <li>Create a new MCP connector pointing to <code>${MCP_ENDPOINT_URL}</code>.</li>
            <li>Sign in with Google OAuth to grant read and write access to your MacroSync data.</li>
          </ol>
        </div>
      </div>
    </div>
  </div>
</section>

<section class="section" id="how-it-works">
  <div class="wrap">
    <h2>How the bridge works</h2>
    <p class="section-intro">Every step stays tied to your own Google account, moving nutrition and weight records cleanly in both directions.</p>
    <div class="flow-grid">
      <div class="flow-node">
        <h3>MacroFactor</h3>
        <p>Reads and writes daily food logs and scale weight through its built-in Health Connect integration.</p>
      </div>
      <div class="flow-arrow">${ARROW_SVG}</div>
      <div class="flow-node">
        <h3>Health Connect</h3>
        <p>Stores on-device Android nutrition and weight records locally with explicit per-app permissions.</p>
      </div>
      <div class="flow-arrow">${ARROW_SVG}</div>
      <div class="flow-node">
        <h3>MacroSync App</h3>
        <p>Syncs Health Connect entries, imports MacroFactor <code>.xlsx</code> targets, and writes queued AI logs.</p>
      </div>
      <div class="flow-arrow">${ARROW_SVG}</div>
      <div class="flow-node">
        <h3>AI Assistant (MCP)</h3>
        <p>Queries remaining macros, weight trend, and expenditure, or logs meals directly from chat.</p>
      </div>
    </div>
  </div>
</section>

<section class="section" id="faq">
  <div class="wrap-narrow">
    <h2>Good to know</h2>
    <p class="section-intro">Important Health Connect details and quick tips before your first day of logging.</p>
    <div class="faq-list">
      <details class="faq-item" open>
        <summary>
          <span>MacroFactor's "one source per day" Health Connect quirk</span>
          ${CHEVRON_SVG}
        </summary>
        <div class="faq-body">
          <p>On any given calendar day, MacroFactor will not merge Health Connect nutrition imports with food logged natively inside MacroFactor. Pick one source per day: either log the full day through MacroSync and your AI assistant (MacroFactor imports the whole day from Health Connect), or log natively in MacroFactor (MacroSync still reads those entries back from Health Connect so your AI stays up to date).</p>
        </div>
      </details>

      <details class="faq-item">
        <summary>
          <span>Enable Nutrition and Weight permissions inside MacroFactor</span>
          ${CHEVRON_SVG}
        </summary>
        <div class="faq-body">
          <p>Granting permissions inside MacroSync is only half of the setup. Inside MacroFactor, open <strong>More &rarr; Integrations &rarr; Health Connect</strong> and turn on both <strong>Read</strong> and <strong>Write</strong> for <strong>Nutrition</strong> and <strong>Weight</strong>.</p>
        </div>
      </details>

      <details class="faq-item">
        <summary>
          <span>Why an occasional MacroFactor .xlsx export is still needed</span>
          ${CHEVRON_SVG}
        </summary>
        <div class="faq-body">
          <p>Android Health Connect only exchanges food logs and scale weight. It does not expose MacroFactor's macro targets, expenditure (TDEE), or custom recipes. Export via <strong>MacroFactor &rarr; More &rarr; Data Export &rarr; Export All (.xlsx)</strong> and share the file directly to MacroSync every 1 to 2 weeks, or set custom daily macro targets in MacroSync Settings.</p>
        </div>
      </details>

      <details class="faq-item">
        <summary>
          <span>Background sync schedule vs. instant sync</span>
          ${CHEVRON_SVG}
        </summary>
        <div class="faq-body">
          <p>Meals logged through Gemini, Claude, or ChatGPT queue securely on the server until the MacroSync Android app writes them into Health Connect. Background sync runs automatically every <strong>1 hour</strong> by default. To push queued meals right away, open MacroSync or pull down to refresh on the Home screen.</p>
        </div>
      </details>

      <details class="faq-item">
        <summary>
          <span>Why some food entries cannot be edited or deleted in MacroSync</span>
          ${CHEVRON_SVG}
        </summary>
        <div class="faq-body">
          <p>Android Health Connect enforces strict record ownership: an app can only edit or delete records that it created. Entries logged through MacroSync or your AI assistant can be edited or deleted directly in MacroSync, while entries logged natively inside MacroFactor must be edited inside MacroFactor.</p>
        </div>
      </details>

      <details class="faq-item">
        <summary>
          <span>Live scale weight vs. expenditure, plus quick app gestures</span>
          ${CHEVRON_SVG}
        </summary>
        <div class="faq-body">
          <p>The Weight card displays your latest live scale weigh-in from Health Connect, while your Expenditure (TDEE) figure comes from your MacroFactor <code>.xlsx</code> import.</p>
          <p>On the MacroSync Home screen, swipe left or right to move between days, pull down to sync immediately, and tap any food entry to re-log it today or save it as a reusable Saved Meal.</p>
        </div>
      </details>
    </div>
  </div>
</section>
`;

  return renderPageShell({
    title: "MacroSync",
    description:
      "Open-source bridge connecting MacroFactor, Android Health Connect, and AI assistants (Gemini, Claude, ChatGPT) over MCP.",
    activePath: "/",
    body,
    script: LANDING_SCRIPT,
  });
}

export function renderSupportPage(env: Env): Response {
  const supportUrl = parseValidSupportUrl(env.SUPPORT_URL);
  if (supportUrl) {
    return new Response(null, {
      status: 302,
      headers: {
        Location: supportUrl,
        "Cache-Control": "no-store",
      },
    });
  }

  const panelHtml = `<div class="support-panel">
        <h2>Free and open source</h2>
        <p>MacroSync is 100% free and open source under the MIT License. The best way to support the project right now is to star the repository on GitHub or share feedback.</p>
        <div class="support-actions">
          <a class="btn-primary" href="${GITHUB_URL}" target="_blank" rel="noopener noreferrer">Star on GitHub</a>
        </div>
        <p class="support-note">A tip link is coming soon. Thank you for using MacroSync.</p>
      </div>`;

  const body = `
<section class="page-head">
  <div class="wrap-narrow">
    <h1>Support MacroSync</h1>
    <p>Built as a personal open-source companion for MacroFactor, Android Health Connect, and modern MCP-compatible AI assistants.</p>
  </div>
</section>
<section class="prose">
  <div class="wrap-narrow">
    ${panelHtml}
  </div>
</section>
`;

  return renderPageShell({
    title: "Support MacroSync",
    description: "Support MacroSync, a free and open-source MacroFactor and Health Connect MCP bridge.",
    activePath: "/support",
    body,
  });
}

export function renderPrivacyPage(): Response {
  const body = `
<section class="page-head">
  <div class="wrap-narrow">
    <h1>MacroSync Privacy Policy</h1>
    <p>How MacroSync handles your Google account identity and nutrition, weight, target, and expenditure records.</p>
  </div>
</section>
<section class="prose">
  <div class="wrap-narrow">
    <h2>Google Sign-In and account isolation</h2>
    <p>MacroSync uses Google Sign-In solely to identify your account (Google subject ID, email address, and display name) and isolate your nutrition, weight, macro target, and expenditure data from other users.</p>

    <h2>Private storage and access</h2>
    <p>Your data is stored privately in Cloudflare D1, is never sold or shared with third parties, and is only accessed by the Android companion app and MCP clients you explicitly authorize.</p>

    <h2>Revoking access</h2>
    <p>You may revoke access or sign out at any time from the MacroSync Android app or your Google Account permissions page.</p>
  </div>
</section>
`;

  return renderPageShell({
    title: "MacroSync Privacy Policy",
    description: "Privacy Policy for MacroSync, covering Google Sign-In, Cloudflare D1 storage, and access revocation.",
    activePath: "/privacy",
    body,
  });
}
