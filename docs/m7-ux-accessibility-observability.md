# M7 UX, accessibility, localization, and observability

M7 keeps the M0–M6 authoritative room boundary while making the complete
browser flow mobile-first and Bahasa Indonesia. The UI uses semantic headings,
labels, forms, buttons, live status/error regions, visible keyboard focus, and
a dismissible focus-returning reveal warning. User text is rendered as React
text only; it is never interpreted as HTML, Markdown, or rich text.

The layout targets 360px and up without horizontal overflow. Primary controls
have comfortable touch targets, answer fields provide mobile keyboard hints,
the accepted letter is prominent, leaderboards wrap safely, and selection
animation is presentation-only. `prefers-reduced-motion` disables animation
without changing server authority.

Server operational logs are one JSON line containing only the allow-listed room
or player identifier, command, version/state before and after, stable error
code, and duration. Prior version/state fields are `null` unless an
authoritative prior value was observed; client expectations are never reported
as observed state. The logger does not accept or serialize request bodies,
provider errors, answers, display names, tokens, or credentials. M7 adds no
analytics vendor, tracking SDK, persistent identity, dashboard, or external
analytics transmission; local/preview operational logs are sufficient.

Run `npm run check` for the complete application, security, bundle, and build
gate.
