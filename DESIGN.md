# AI Agent Dashboard — Design System & UX Direction

**Status:** Primary design specification
**Scope:** Complete redesign of the existing dashboard
**Design philosophy:** Functional minimalism, expressive structure, personal workspace.

---

## 1. Design Philosophy

Build an AI agent dashboard that feels like a thoughtfully crafted professional application, not a generic AI SaaS template.

The interface should feel:
- Minimal, but not empty.
- Technical, but not intimidating.
- Customizable, but not chaotic.
- Visually expressive, but never decorative without purpose.
- Professional enough for daily, long-duration use.

The design must prioritize actual user workflows over impressive screenshots.

### Creative freedom

The design agent has freedom to determine:
- Which sections belong in the application.
- Which features deserve their own tabs.
- What information belongs on the main dashboard.
- Which widgets should be available.
- How navigation should be organized.
- How users should discover and access features.

Do not blindly copy an existing dashboard structure. First understand the product, its existing functionality, its intended users and the tasks they perform.

**Do not invent backend capabilities.** Where functionality is not implemented, design honest placeholders or clearly identified future states.

---

## 2. Visual Identity

### 2.1 Dark theme — Obsidian

The dark theme must use genuinely dark black surfaces.

| Token | Starting value |
|---|---|
| Main background | `#08090A` |
| Primary surface | `#111214` |
| Secondary surface | `#18191C` |
| Elevated surface | `#202226` |
| Primary text | `#F3F3F0` |
| Secondary text | `#A1A19E` |
| Muted text | `#777873` |
| Border | `#292A2D` |

Avoid turning every surface into the same shade of grey. Establish depth through subtle differences in luminance.

### 2.2 Light theme — Marble

The light theme should feel like white marble or premium editorial paper, not a default white admin panel.

| Token | Starting value |
|---|---|
| Main background | `#F5F4F0` |
| Primary surface | `#FFFFFF` |
| Secondary surface | `#EFEEE9` |
| Elevated surface | `#FFFFFF` |
| Primary text | `#242321` |
| Secondary text | `#686761` |
| Muted text | `#89877F` |
| Border | `#E1DFD8` |

Use extremely subtle tonal variation. Marble should be communicated through material-inspired colour and surface treatment, not distracting marble photographs or textures everywhere.

### 2.3 Accent palette system

Users must be able to customize their accent palette independently of their selected theme.

Provide a curated selection:
- Red
- Blue
- Green
- Yellow
- Orange
- Purple
- Pink
- Teal
- Neutral / Monochrome

Requirements:
- Provide carefully selected shades for light and dark themes.
- Maintain readable foreground and background combinations.
- Use semantic tokens rather than hardcoded colours.
- Apply accent colours consistently to buttons, selections, focus indicators, charts and interactive states.
- Never apply every accent colour simultaneously.
- Allow users to select a palette preview before applying it.
- Include a reset-to-default option.

Status colours must remain semantically meaningful. A user's accent selection must not turn errors into success indicators.

---

## 3. Typography

Use a deliberate typography system.

Explore:
- Inter or Geist for interface typography.
- IBM Plex Mono or Geist Mono for technical information.
- An expressive display typeface for selected headers if the product identity benefits from it.

Rules:
- Clear hierarchy between page titles, section headings, widget titles and supporting information.
- Use monospaced typography for execution IDs, timestamps, code-related metadata and technical labels.
- Avoid using monospace for every heading.
- Avoid excessive uppercase labels and artificial letter spacing.
- Use large typography selectively.

### Brutalist undertone

Introduce restrained brutalist elements where appropriate:
- Strong, confident page headings.
- Occasional oversized typography.
- Sharp separators.
- High-contrast editorial labels.
- Selective hard-edged surfaces.
- Asymmetric compositions where they improve hierarchy.

Do not make the entire application look like a brutalist portfolio website.

---

## 4. Layout System — Bento Grid

Use a responsive bento-grid approach for the dashboard.

The layout should feel composed rather than mechanically uniform.

Requirements:
- Different widget sizes.
- Clear visual hierarchy.
- Intentional use of whitespace.
- Consistent spacing.
- Responsive grid behaviour.
- No arbitrary card placement.
- No unnecessary nested containers.

Widgets should be able to occupy different grid spans depending on their importance.

### Widget customization

Users must be able to:

1. Drag widgets to rearrange their positions.
2. Resize widgets horizontally and vertically.
3. Add available widgets.
4. Remove widgets.
5. Hide widgets temporarily.
6. Restore the default layout.
7. Save their personalized arrangement.
8. Have layouts adapt to smaller screens.

Provide a dedicated dashboard edit mode.

During edit mode:
- Show subtle drag handles.
- Display resize handles only when appropriate.
- Make draggable areas obvious.
- Prevent accidental interaction with widget content.
- Provide Save, Cancel and Reset actions.
- Support undoing unsaved layout changes.

Outside edit mode, the dashboard should look clean and distraction-free.

Use responsive breakpoints and sensible minimum widget dimensions. Content must reflow rather than become clipped.

Research React Grid Layout or an equivalent solution before selecting an implementation.

---

## 5. Glassmorphism

Use glass effects selectively.

Appropriate locations:
- Floating command palette.
- Popovers.
- Contextual menus.
- Floating toolbars.
- Modal overlays.
- Small navigation overlays.

Rules:
- Subtle transparency.
- Restrained backdrop blur.
- Visible borders.
- Adequate contrast.
- Avoid stacking multiple translucent layers.
- Avoid using glass as the default background for every widget.

The effect should add depth, not reduce readability.

---

## 6. Iconography

**Preferred library: Phosphor Icons.**

Documentation: https://phosphoricons.com/

React package: https://github.com/phosphor-icons/react

Use:
- Regular weight for standard navigation and controls.
- Light weight only for larger, visually prominent icons.
- Fill weight for selected navigation states where appropriate.

Alternative: Tabler Icons, https://tabler.io/icons

Rules:
- Use one primary icon family throughout the application.
- Do not mix Lucide, Font Awesome, Material Icons and random SVGs.
- No emoji as interface icons.
- No generic AI-generated iconography.
- No decorative icons without meaning.
- Use consistent icon sizing and alignment.
- Always pair unfamiliar actions with text labels or tooltips.
- Use accessible labels for icon-only controls.

---

## 7. Navigation & Information Architecture

The design agent must determine the final navigation structure after inspecting the existing application.

Do not assume that every possible feature deserves a separate tab.

Organize the application around user intent.

Potential areas to evaluate:
- Overview / Dashboard.
- Agents and agent management.
- Tasks and executions.
- Workspaces and projects.
- Activity and execution history.
- Models and providers.
- Files and generated artifacts.
- Integrations.
- Settings and personalization.

These are candidates, not mandatory tabs.

### Navigation rules

- Prioritize frequently used destinations.
- Group related destinations.
- Use understandable labels.
- Avoid deeply nested navigation.
- Keep the primary action easy to reach.
- Provide clear active navigation states.
- Preserve context when moving between related views.

Evaluate sidebar, compact sidebar and top navigation layouts before choosing one.

The final structure must suit the actual product.

---

## 8. First-Time User Experience

Design a guided but non-intrusive onboarding experience.

The first-time experience should follow this general progression:

### Step 1 — Welcome

Explain what the application does in plain language.

Avoid generic marketing copy.

### Step 2 — Initial configuration

Determine which setup steps are genuinely required by the product.

Potential steps include:
- Connecting an AI provider.
- Configuring credentials.
- Selecting an initial model or automatic routing.
- Creating or selecting a workspace.

Do not force optional configuration.

### Step 3 — First successful action

Guide the user towards completing one meaningful task.

Show how to start, execute and inspect an agent task.

### Step 4 — Introduce the workspace

Explain the important dashboard elements contextually.

Use short tooltips or guided highlights, not a lengthy tutorial.

### Step 5 — Personalization

Introduce optional customization:
- Theme selection.
- Accent palette.
- Dashboard arrangement.
- Widget preferences.

### Onboarding principles

- Make progress visible.
- Allow skipping optional steps.
- Persist completed setup steps.
- Provide helpful empty states.
- Avoid asking users for information that can be inferred safely.
- Never make the user configure everything before experiencing the product.
- Make returning users land directly in their workspace.

The application should remain useful even when a user has not completed optional setup.

---

## 9. Interaction Design

Every interactive element must have intentional behaviour.

Define:
- Hover states.
- Focus states.
- Active states.
- Disabled states.
- Loading states.
- Success states.
- Error states.
- Empty states.

Interactions should feel responsive and predictable.

### Motion

Use restrained motion:
- Short transitions.
- Subtle hover feedback.
- Smooth widget rearrangement.
- Meaningful loading indicators.
- Clear transitions between application states.

Avoid:
- Constant animations.
- Decorative floating elements.
- Excessive spring effects.
- Unnecessary parallax.
- Animation that delays important actions.

Respect reduced-motion preferences.

---

## 10. Anti-AI-Slop Requirements

Read and apply this design skill before making design decisions:

https://github.com/jalaalrd/anti-ai-slop-design

Treat its references as design-review material, especially:
- slop.md
- direction.md
- apps.md
- components.md
- polish.md
- mobile.md
- stress-test.md
- review.md

Avoid common generated-interface patterns:

- Purple/blue gradient backgrounds.
- Random glowing blobs.
- Excessive rounded cards.
- Every component inside a separate bordered container.
- Generic metric-card dashboards.
- Unnecessary charts.
- Rainbow status badges.
- Randomly coloured icon backgrounds.
- Excessive pills.
- Fake activity data.
- Generic copy such as "Unlock your productivity".
- Decorative elements that do not communicate anything.
- Identical layouts repeated across every page.

Do not simply replace one AI-generated aesthetic with another.

Develop a visual identity based on the product's actual purpose.

Use realistic sample data when mock data is required. Never present mock data as live information.

---

## 11. Accessibility & Responsive Design

Follow WCAG 2.2 AA as the accessibility target.

Requirements:
- Minimum 4.5:1 contrast for normal text.
- Minimum 3:1 contrast for large text.
- Do not use colour as the only way to communicate status.
- Visible keyboard focus.
- Accessible form labels.
- Keyboard-operable navigation and controls.
- Appropriate semantic HTML.
- Support reduced motion.
- Responsive layouts for desktop, tablet and mobile.

Test both themes independently.

Customization must not break accessibility.

---

## 12. Design Tokens & Architecture

Build a reusable design system.

Define central tokens for:
- Colours.
- Typography.
- Spacing.
- Border radius.
- Borders.
- Shadows.
- Elevation.
- Motion.
- Component dimensions.
- Grid breakpoints.

Requirements:
- Theme switching must use shared semantic tokens.
- Accent palettes must be configurable.
- Avoid scattered hardcoded colour values.
- Components should not independently invent their own styling rules.
- Maintain reusable components and consistent interaction patterns.

Persist user preferences appropriately:
- Theme.
- Accent palette.
- Widget arrangement.
- Widget sizes.
- Visibility preferences.

Use existing project architecture and storage mechanisms where possible.

Do not introduce unnecessary dependencies.

---

## 13. Dashboard Content & Widget Decisions

The design agent owns the decision of what appears on the dashboard.

Before choosing widgets, investigate:
1. What can the product actually do?
2. What does the user need to know immediately?
3. What tasks are most frequently performed?
4. Which information requires immediate attention?
5. Which information belongs in secondary pages?
6. Which components genuinely benefit from being widgets?

Prioritize actionable information over vanity metrics.

Every widget must justify its existence.

For each widget, establish:
- Purpose.
- Information displayed.
- Primary action.
- Empty state.
- Loading state.
- Error state.
- Minimum size.
- Resizing behaviour.

Avoid filling the dashboard simply to make it look busy.

---

## 14. Quality Assurance

Use Playwright MCP to inspect and test the application.

The redesign is not complete until the actual rendered interface has been inspected.

Required checks:

### Visual
- Dark theme.
- Light theme.
- All available accent palettes.
- Typography consistency.
- Spacing and alignment.
- Bento-grid balance.
- Glass effect readability.
- Widget overflow.

### Functional
- Theme switching.
- Palette switching.
- Widget dragging.
- Widget resizing.
- Widget visibility.
- Layout persistence.
- Reset and cancel functionality.
- Navigation.
- Onboarding.
- Responsive behaviour.

### Responsive
Test desktop, tablet and mobile viewports.

### Accessibility
Check keyboard navigation, focus indicators, contrast and reduced-motion behaviour.

Capture screenshots before and after the redesign.

Fix issues discovered during inspection. Do not merely report them.

---

## 15. Definition of Done

The redesign is complete when:

- The old visual system has been replaced with a coherent new design.
- Both themes are implemented.
- Accent palettes work.
- Dashboard widgets can be rearranged and resized.
- User preferences persist.
- Navigation is based on real product functionality.
- First-time onboarding is usable.
- Responsive behaviour is verified.
- Icons are consistent.
- No generic AI-dashboard patterns remain.
- No fake product capabilities or live data are introduced.
- Playwright checks have been performed.
- The application builds and existing functionality remains intact.

**Final principle: Build a workspace that users can make their own, without making them work to understand it.**
