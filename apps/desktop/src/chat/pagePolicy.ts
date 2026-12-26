/**
 * The policy written into an HTML file before it is shown: nothing may load from anywhere (no scripts, frames, fonts,
 * styles or images from other sites, no form posts); the page's own inline styles and embedded `data:` images may.
 * The frame's empty `sandbox` already turns scripts, forms, pop-ups and navigation off; this keeps the page from
 * reaching the network on its own, whatever policy the app runs under. A policy can only narrow the one the page
 * inherits: where the app's own policy forbids inline styles (the packaged app), the page shows unstyled.
 */
export const pagePolicy = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'";

const leadingDoctype = /^\s*<!doctype[^>]*>/i;

/**
 * The file's HTML with the policy as the very first element, so it is in force before anything in the file is read.
 * It never looks for the file's own `<head>`: a file (written by an agent, so possibly steered by what it read) could
 * hide a fake one in a comment or a string. The parser puts the policy in the head it opens for it; the file's own
 * `<html>` and `<head>` tags then add to those. Only a doctype at the very start is kept in front, so a normal page
 * still renders in standards mode.
 */
export function withPagePolicy(html: string) {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${pagePolicy}">`;
  const doctype = leadingDoctype.exec(html)?.[0];
  return doctype ? doctype + meta + html.slice(doctype.length) : '<!doctype html>' + meta + html;
}
