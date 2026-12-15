# Security policy

## Reporting a vulnerability

Please report security problems privately through GitHub Security Advisories: open the repository's **Security** tab and choose **Report a vulnerability**. Do not file a public issue, pull request or discussion for a security problem.

Include what you found, the steps or a proof of concept to reproduce it, and the impact you expect. You should get a reply within 7 days. Please give a reasonable time to fix the problem before you disclose it publicly.

## Supported versions

Only the latest code on `main` (and the GitHub Pages site built from it) receives fixes.

## Scope notes

- RealTerra runs entirely in the browser. Plans, research session data and map downloads stay in the browser's storage on the device.
- The optional Google Maps Platform key is entered by the user and, only if they tick "remember", stored in that browser's `localStorage`. Restrict any key you use to your own domain in the Google Cloud console.
- `python serve.py --lan` exposes the app to everyone on the local network while it runs. Use it only on networks you trust.
