<h1>
  <img src="Logo.png" alt="Stylo logo" width="28" style="vertical-align: middle;">
  Stylo
</h1>

**Stylo** is a lightweight Firefox extension for writing, managing, and applying custom CSS to websites.

You can now install Stylo directly from the [Mozilla Add-ons Store](https://addons.mozilla.org/en-US/firefox/addon/stylo/)

## Features

- Create styles for a domain, a full URL prefix, or a regular expression.
- Write CSS in a real code editor: line numbers, syntax colors, auto-indent, bracket matching, property suggestions, and error markers. It works offline. Ctrl+S saves the open style. Warnings show CSS the browser would ignore (unknown properties, invalid values, unclosed braces).
- See changes live on open tabs while typing, before saving.
- Apply global CSS across websites, with its own on/off switch.
- Edit CSS variables alongside each style; a built-in `?` hint shows an example.
- Every style is injected separately, so a mistake in one style cannot break the others.
- Enable or disable Stylo and individual styles from the popup.
- Add a style for the currently active website.
- Re-evaluate matching rules after single-page-app URL changes.
- Import and export JSON backups; imports are validated before replacement.
- Search saved styles by name or site from the manager; each style is one row in the sidebar, sorted by name.
- Open Global CSS by default; choose a style in the sidebar to edit just that style.
- Choose Light, Dark, or Auto theme modes.
- Keep one manager tab open and reuse it for requests from the popup.
- Keep unsaved edits when the manager re-renders; prompt before leaving an editing context, and warn before the manager tab is closed or reloaded with unsaved changes.

## Installation

### From Mozilla Add-ons

Install Stylo from the [Mozilla Add-ons Store](https://addons.mozilla.org/en-US/firefox/addon/stylo/) and click **Add to Firefox**.

### From source (for development)

1. Download or clone this source repository.
2. Open Firefox and navigate to `about:debugging`.
3. Select **This Firefox**.
4. Click **Load Temporary Add-on**.
5. Select the `manifest.json` file from the `custom-css-firefox` folder.

A temporary add-on is removed when Firefox restarts. To rebuild the code editor bundle, see `BUILDING.md`.

## Usage

1. Click the Stylo icon in the Firefox toolbar to open the popup.
2. Use the master switch to enable or disable Stylo globally.
3. If the active website has no matching style, click **Add CSS for ...**.
4. Open the manager; it starts on Global CSS. Choose a style from the sidebar to edit it. Use + to add another style, even for a site that already has one.
5. Use the backup controls in the manager to export or import JSON.

## Matching and scope

Domain targets are normalized as hostnames and already match all subdomains, so wildcards such as `*.example.com` are rejected; enter `example.com`. URL-prefix targets must be full HTTP or HTTPS URLs. Regex targets are length-limited; nested quantified groups, quantified alternations, backreferences, and more than one `.*` / `.+` in the middle of a pattern are conservatively rejected (a single wildcard at the end is allowed). This is not a formal runtime guarantee for every JavaScript regular expression.

Stylo applies styles in the top-level page context. Iframes are not included. Firefox internal and other restricted pages may also prevent content-script injection.

## Backups

Export saves the data currently stored by Firefox. Manual saves and imports share the same per-style and aggregate size limits; exports are checked to ensure the resulting file fits Stylo's import limits. Import validates the complete file—including targets, variables, size limits, and unique style IDs—before asking for confirmation and replacing the included settings. A style with an invalid target (for example an old `*.example.com`) is skipped and listed in the confirmation instead of blocking the whole import. Unsaved editor drafts are not included in an export.

## Privacy

Stylo has no external service dependency. It does not use a server, CDN, remote JavaScript, remote CSS, or external fonts for its core functionality. Styles and preferences are stored locally in Firefox.

## Development notes

The extension uses Manifest V2 for Firefox. The CSS editor is CodeMirror 6, bundled locally (see `BUILDING.md`).

## About

Project repository: [github.com/Arvanta/Stylo](https://github.com/Arvanta/Stylo)

## License

Stylo is licensed under the MIT License. See [`LICENSE`](LICENSE).
