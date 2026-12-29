# Expo HAS CHANGED

Read the exact versioned docs at https://docs.expo.dev/versions/v52.0.0/ before writing any code.

# UI Design Rules & Visual QA Gate

Before modifying any UI, layout, theme token, component, or screen, read [docs/UI_DESIGN_RULES.md](docs/UI_DESIGN_RULES.md) and follow all 25 IronBase/PowerLog design rules (5-tier concentric radius + whitelist-only `full`, `4/8/12/16/24/32/48` spacing, unified SVG iconography, WCAG ≥ 4.5:1 contrast in light & dark modes, tablet `isTablet` + desktop `maxWidth` constraints, and no card-in-card or pill overuse).

**Mandatory delivery gate**: Never declare a UI task complete by reading code alone. Always start the local preview (`npm run build:web` when web UI changed, then `npm --prefix backend run dev`), inspect real browser screenshots across **Desktop (`1440x900`)**, **Tablet (`834x1194`)**, and **Mobile (`390x844`)** in both **Light and Dark** modes against the 9-point checklist in `docs/UI_DESIGN_RULES.md`, fix any defects found, and re-verify with fresh screenshots.
