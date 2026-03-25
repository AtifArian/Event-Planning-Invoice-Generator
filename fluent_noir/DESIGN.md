# Design System Document: Editorial Dark Mode

## 1. Overview & Creative North Star
**Creative North Star: "The Architectural Ledger"**

This design system moves beyond the standard utility of an invoicing app to create a high-end, editorial experience. It draws inspiration from premium architectural portfolios and Swiss minimalism. We are not just building a "dark mode tool"; we are creating a digital workspace that feels like a physical desk made of obsidian and glass. 

To break the "template" look, we utilize **Intentional Asymmetry**. Instead of perfectly centered grids, we use the two-column layout to create a "Primary/Detail" relationship where the sidebar acts as a heavy anchor and the main content flows with significant breathing room. The goal is a high-contrast, prestigious environment where every invoice feels like a curated document.

---

## 2. Colors & Surface Philosophy

### Palette Implementation
The palette is restricted to a monochromatic spectrum to maintain an atmosphere of authority and precision.

*   **Background:** `#131313` (Deep Charcoal)
*   **Primary (CTA):** `#FFFFFF` (Solid White)
*   **On-Primary (CTA Text):** `#1a1c1c` (Off-Black)
*   **Surface Tiers:** 
    *   `surface_container_lowest`: `#0e0e0e` (Deepest wells/Inputs)
    *   `surface_container`: `#201f1f` (Standard cards)
    *   `surface_container_highest`: `#353534` (Elevated overlays/Modals)

### The "No-Line" Rule
Traditional 1px borders are strictly prohibited for sectioning. We define space through **Tonal Transitions**. To separate the navigation sidebar from the main stage, use a shift from `surface` to `surface_container_low`. If a section needs to stand out, let the background color shift do the work, not a line.

### The "Glass & Gradient" Rule
To prevent the dark mode from feeling "flat" or "muddy," use Glassmorphism for floating elements (like invoice action bars).
*   **Token:** `surface_variant` at 60% opacity with a `20px` backdrop-blur.
*   **Signature Texture:** Use a subtle linear gradient on Primary CTAs—`primary` to `primary_container`—at a 135-degree angle to give the white button a "satin" finish rather than a flat plastic look.

---

## 3. Typography
We utilize **Segoe UI** (interpreted here via the Inter scale for web-standard precision) to maintain the Windows 11 Fluent DNA while pushing an editorial scale.

*   **Display-LG (3.5rem):** Reserved for total revenue or primary brand headings. Tracking: -0.02em.
*   **Headline-SM (1.5rem):** Used for Section Titles (e.g., "Active Invoices").
*   **Body-MD (0.875rem):** The workhorse for invoice line items.
*   **Label-SM (0.6875rem):** All-caps with +0.05em tracking for metadata like "DATE DUE" or "STATUS."

**Editorial Intent:** Use high contrast in scale. Pair a `Display-LG` numerical value with a `Label-SM` descriptor immediately adjacent to it to create a sophisticated, high-end look.

---

## 4. Elevation & Depth

### The Layering Principle
Depth is achieved by "stacking" tones. 
1.  **Level 0 (Base):** `surface` (#131313) - The main app background.
2.  **Level 1 (Content):** `surface_container_low` (#1c1b1b) - Main workspace area.
3.  **Level 2 (Cards):** `surface_container` (#201f1f) - Individual invoice cards.

### Ambient Shadows
For floating modals or dropdowns, use "Atmospheric Shadows":
*   **Shadow:** `0px 24px 48px rgba(0, 0, 0, 0.5)`
*   **Ghost Border Fallback:** If a boundary is required for accessibility, use the `outline_variant` token at **15% opacity**. Never use 100% opaque borders.

---

## 5. Components

### Buttons
*   **Primary:** Solid `primary` (White) background, `on_primary` (Black) text. Radius: `xl` (0.75rem). 
*   **Secondary:** Ghost style. No background. `outline` border at 20% opacity. Text: `primary`.
*   **Tertiary:** Text only. `on_surface_variant` color. Shifts to `primary` on hover.

### Input Fields
*   **Styling:** Use `surface_container_lowest` for the field background. 
*   **Shape:** `md` (0.375rem) corners.
*   **Interaction:** On focus, the border does not light up; instead, the background shifts to `surface_container_high`.

### Cards & Lists (The "No Divider" Rule)
*   Forbid the use of horizontal rules (`<hr>`). 
*   To separate invoice line items, use a `2.5rem` (Space 10) vertical gap or a subtle toggle of background color between `surface_container` and `surface_container_low`.

### Event-Specific Components
*   **Status Badges:** Use `secondary_container` with `on_secondary_container` text. Keep them small, using the `label-sm` type scale.
*   **Timeline Tracker:** A vertical line using `outline_variant` at 10% opacity, with `primary` (white) dots for completed milestones.

---

## 6. Do’s and Don’ts

### Do:
*   **Embrace Negative Space:** If a screen feels "empty," leave it. Premium design is defined by what isn't there.
*   **Use Fluent Icons:** Use "Regular" weight for inactive states and "Filled" for active states.
*   **Standardize Radii:** Use `xl` (12px) for large containers and `md` (8px) for internal components like inputs.

### Don't:
*   **Don't use pure Black (#000):** It causes "smearing" on OLED screens and feels "cheap." Stick to the `surface` tokens.
*   **Don't use Dividers:** Avoid the urge to put a line between everything. Use the `Spacing Scale` (Space 8 or 10) to create separation.
*   **Don't use Color for Meaning only:** While `error` (#ffb4ab) is available, use it sparingly. In a high-end system, a subtle icon or a shift in typography is often more "premium" than a bright red box.