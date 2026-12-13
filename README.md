# vite-plugin-google-fonts

Self-host Google Fonts in any Vite app. The plugin downloads the fonts you pick, caches them in your project, and gives you one stylesheet with local `@font-face` rules, CSS variables and, if you use Tailwind CSS v4, theme mappings.

- **No requests to Google from your visitors.** Font files are bundled with your app like any other asset.
- **Typed configuration.** Every Google Fonts family, weight, style and subset is autocompleted and checked.
- **Only what you use.** For static (non-variable) fonts, a build scans your source for the weights you use and downloads only those.
- **Tailwind CSS v4 ready.** Each `variable` you set becomes a theme font, so `font-sans` or `font-display` just work.
- **No layout shift.** A local fallback font is resized to match each web font, so text doesn't jump when the font arrives.
- **Cached.** Fonts are downloaded once and reused, including when you switch between `vite dev` and `vite build`.

## Installation

```bash
pnpm add -D vite-plugin-google-fonts
# or: npm i -D vite-plugin-google-fonts / yarn add -D vite-plugin-google-fonts
```

Requires Node.js 22.12 or later and Vite 7 or 8.

## Usage

Add the plugin and choose your fonts. Family names use underscores in place of spaces (`JetBrains_Mono`).

```ts
// vite.config.ts
import { defineConfig } from 'vite'
import googleFonts from 'vite-plugin-google-fonts'

export default defineConfig({
  plugins: [
    googleFonts({
      fonts: {
        Inter: { variable: '--font-sans' },
        JetBrains_Mono: { variable: '--font-mono' },
      },
    }),
  ],
})
```

Then import the generated stylesheet from your CSS entry file:

```css
/* src/index.css */
@import "tailwindcss";
@import "vite-plugin-google-fonts/fonts.css";
```

It can be imported from JavaScript too: `import 'vite-plugin-google-fonts/fonts.css'`.

### With Tailwind CSS v4

Every `variable` becomes a Tailwind theme font. With the config above, `font-sans` uses Inter and `font-mono` uses JetBrains Mono. Pick any name: `variable: '--font-display'` gives you `font-display`.

### Without Tailwind

The stylesheet defines your variables on `:root`, so use them directly:

```css
body {
  font-family: var(--font-sans);
}
```

Each family also gets a variable named after it, whether or not you set `variable`: `--font-inter`, `--font-jetbrains-mono`.

## Options

```ts
googleFonts({
  fonts: { /* families, see below */ },
  optimizeWeights: true,
  output: undefined,
})
```

| Option | Default | Description |
| --- | --- | --- |
| `fonts` | (required) | The families to include, each with its own options. |
| `optimizeWeights` | `true` | During builds, download only the static weights your source uses. See [Weight optimization](#weight-optimization). |
| `output` | none | Also write the stylesheet to this path, relative to the Vite root, for example `'src/fonts.css'`. See [Editor support](#editor-support). |

### Font options

```ts
googleFonts({
  fonts: {
    Poppins: {
      variable: '--font-display',
      styles: ['normal', 'italic'],
      subsets: ['latin', 'latin-ext'],
      display: 'swap',
      fallback: 'system-ui, sans-serif',
    },
  },
})
```

| Option | Default | Description |
| --- | --- | --- |
| `variable` | none | A CSS custom property for this family, such as `'--font-sans'`. Also becomes a Tailwind theme font. |
| `styles` | `['normal']` | `'normal'` and/or `'italic'`, as the family supports. |
| `subsets` | `['latin']` | Character subsets to include, such as `'latin-ext'` or `'cyrillic'`. |
| `display` | `'swap'` | The [`font-display`](https://developer.mozilla.org/docs/Web/CSS/@font-face/font-display) strategy: `'auto'`, `'block'`, `'swap'`, `'fallback'` or `'optional'`. |
| `fallback` | by category | The font stack used before the font loads, or if it fails. Sans-serif families default to `system-ui, sans-serif`, serif to `ui-serif, serif`, monospace to `ui-monospace, monospace`, and others to `sans-serif`. |
| `adjustFallback` | `true` | Add a size-matched fallback face. See [Fallback fonts](#fallback-fonts). |
| `preload` | `false` | Preload this family's font files. See [Preloading](#preloading). |
| `axes` | none | Variable axes to include besides weight, such as `['wdth', 'opsz']`. See [Variable axes](#variable-axes). |
| `includeWeights` | none | Only with weight optimization on. Static weights to keep even if the scan doesn't find them, such as `[500, 800]`. |
| `weights` | all | Only with `optimizeWeights: false`. Static weights such as `[400, 700]`, or `'variable'` for families that have a variable version. |

Variable families download one variable font that covers every weight, so weight optimization skips them. With `optimizeWeights: false` you can still list static `weights` for a variable family if you'd rather have separate files.

## Variable axes

Variable families always include their weight axis. Some have more, such as width (`wdth`), optical size (`opsz`), slant (`slnt`) or custom axes like Roboto Flex's `GRAD`. Ask for them with `axes`, and each is included over its full range:

```ts
googleFonts({
  fonts: {
    Roboto_Flex: { variable: '--font-sans', axes: ['wdth', 'opsz'] },
  },
})
```

```css
.condensed {
  font-stretch: 75%;          /* wdth */
}
.display {
  font-variation-settings: 'GRAD' 100;  /* custom axes */
}
```

Optical size is applied automatically by the browser (`font-optical-sizing: auto`). Your editor autocompletes the axes each family has. Every axis makes the font files bigger, so only add the ones you use.

## Fallback fonts

Until a web font loads, the browser shows a fallback font, which is usually wider or narrower than the web font, so the text shifts when the web font arrives. To avoid that, the plugin adds a fallback face for each family: Arial, Times New Roman or Courier New (whichever matches the font's category), resized with `size-adjust` and the `ascent-override`, `descent-override` and `line-gap-override` descriptors to take up the same space as the web font. It's the same technique `next/font` uses, with metrics from [Capsize](https://github.com/seek-oss/capsize).

```css
@font-face {
  font-family: 'Inter Fallback';
  src: local('Arial'), local('Liberation Sans'), local('Arimo');
  ascent-override: 90.44%;
  descent-override: 22.52%;
  line-gap-override: 0.00%;
  size-adjust: 107.12%;
}

:root {
  --font-sans: 'Inter', 'Inter Fallback', system-ui, sans-serif;
}
```

Turn it off for a family with `adjustFallback: false`.

## Preloading

Browsers only start downloading a font once they've parsed the CSS and found text that uses it. Preloading starts the download right away, so the font is more likely to be ready before first paint. Set `preload: true` on the one or two families visible above the fold; every preloaded file competes with your other resources.

```ts
googleFonts({
  fonts: {
    Inter: { variable: '--font-sans', preload: true },
  },
})
```

The plugin preloads the family's upright (non-italic) files in every subset and weight you request, so keep `subsets` to what you need.

In apps with an `index.html`, the links are added automatically, in dev and in builds.

Frameworks that render the document themselves (TanStack Start, SvelteKit, Astro, ...) have no `index.html` for the plugin to change. Import the links from `vite-plugin-google-fonts/preload` and render them in your document head. They work during SSR and point at the built, hashed files.

**TanStack Start** (`src/routes/__root.tsx`):

```tsx
import { preloadLinks } from 'vite-plugin-google-fonts/preload'

export const Route = createRootRoute({
  head: () => ({
    links: [...preloadLinks, { rel: 'stylesheet', href: appCss }],
  }),
})
```

**SvelteKit** (`src/routes/+layout.svelte`):

```svelte
<script>
  import { preloadHtml } from 'vite-plugin-google-fonts/preload'
</script>

<svelte:head>{@html preloadHtml}</svelte:head>
```

**Astro** (in your layout's `<head>`):

```astro
---
import { preloadHtml } from 'vite-plugin-google-fonts/preload'
---
<head>
  <Fragment set:html={preloadHtml} />
</head>
```

`preloadLinks` is an array of `{ rel, href, as, type, crossOrigin }` objects; `preloadHtml` is the same links as an HTML string. If a family sets `preload` and the project has neither an `index.html` nor an import of `vite-plugin-google-fonts/preload`, the plugin warns.

## Weight optimization

Static families have a separate file for each weight. During `vite build`, the plugin scans your source files for the weights you use and downloads only those (plus 400). It recognizes:

- CSS: `font-weight: 600`, `font-weight: bold`, `font: 700 1rem/1.5 ...`
- Inline styles: `fontWeight: 600`, `fontWeight: 'bold'`
- Utility classes: `font-semibold`, `font-bold`, `font-700`, `font-[600]`

`vite dev` downloads every weight, so nothing goes missing while you work.

Weights built at runtime, such as `` `font-${weight}` ``, can't be found by the scan. Add them with `includeWeights`:

```ts
googleFonts({
  fonts: {
    Poppins: { includeWeights: [500, 800] },
  },
})
```

To choose every weight yourself instead, turn the scan off and list them in `weights`:

```ts
googleFonts({
  optimizeWeights: false,
  fonts: {
    Poppins: { weights: [400, 500, 700] },
  },
})
```

## Editor support

Tailwind CSS IntelliSense reads your CSS imports from disk, and the `vite-plugin-google-fonts/fonts.css` it finds in `node_modules` is an empty placeholder. The real stylesheet is generated into `node_modules/.cache/google-fonts`, where the editor doesn't look. If you want your font names autocompleted, set `output`:

```ts
googleFonts({
  output: 'src/fonts.css',
  fonts: { Inter: { variable: '--font-sans' } },
})
```

```css
@import "tailwindcss";
@import "./fonts.css";
```

The file is rewritten only when your fonts change. You can commit it or add it to `.gitignore`.

## How it works

On `vite dev` and `vite build`, the plugin requests each family from the Google Fonts API, keeps the subsets you asked for, downloads the font files, and writes:

```text
node_modules/.cache/google-fonts/
├── fonts.css      the generated stylesheet
├── fonts/         downloaded font files
├── families/      one stylesheet per family and configuration
└── meta.json      cache index
```

`vite-plugin-google-fonts/fonts.css` is an alias for that `fonts.css`, so each project (each app in a monorepo, too) gets its own copy. The cache is safe to delete; it is rebuilt on the next start. Fonts are downloaded only when a configuration isn't cached yet, so later starts work offline.

If Google Fonts can't be reached for a configuration that isn't cached yet (say, you changed `subsets` on a plane), the plugin uses the most recent cached configuration of that family instead and prints a warning. The next start with a connection downloads the right files. A family that was never downloaded still fails the build.

During `vite dev`, the plugin warns if nothing imports the stylesheet.

## License

MIT
