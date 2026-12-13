import { googleFontCatalog } from './generated/font-catalog.js'

export type GoogleFontFamily = keyof typeof googleFontCatalog
export type GoogleFontWeight<TFamily extends GoogleFontFamily> =
    (typeof googleFontCatalog)[TFamily]['weights'][number]
export type GoogleFontStyle<TFamily extends GoogleFontFamily> =
    (typeof googleFontCatalog)[TFamily]['styles'][number]
export type GoogleFontSubset<TFamily extends GoogleFontFamily> =
    (typeof googleFontCatalog)[TFamily]['subsets'][number]
export type GoogleFontCategory<TFamily extends GoogleFontFamily> =
    (typeof googleFontCatalog)[TFamily]['category']
export type GoogleFontSupportsVariable<TFamily extends GoogleFontFamily> =
    (typeof googleFontCatalog)[TFamily]['variable']

/** Variable axes a family has besides weight, such as `'wdth'` or `'opsz'`. */
export type GoogleFontAxis<TFamily extends GoogleFontFamily> =
    (typeof googleFontCatalog)[TFamily] extends { axes: infer TAxes }
        ? Exclude<keyof TAxes, 'wght'> & string
        : never

export const googleFontFamilies = Object.freeze(
    Object.keys(googleFontCatalog),
) as readonly GoogleFontFamily[]

export function isGoogleFontFamily(value: string): value is GoogleFontFamily {
    return Object.hasOwn(googleFontCatalog, value)
}

export type FontDisplay = 'auto' | 'block' | 'swap' | 'fallback' | 'optional'

type FontWeights<TFamily extends GoogleFontFamily> =
    | readonly GoogleFontWeight<TFamily>[]
    | (GoogleFontSupportsVariable<TFamily> extends true ? 'variable' : never)

export type FontFamilyOptions<
    TFamily extends GoogleFontFamily = GoogleFontFamily,
    TOptimize extends boolean = false,
> = {
    /**
     * CSS custom property name assigned on :root.
     * @example '--font-sans'
     */
    variable?: `--${string}`

    /**
     * Font styles to include.
     * @default ['normal']
     * @example ['normal', 'italic']
     */
    styles?: readonly GoogleFontStyle<TFamily>[]

    /**
     * Character subsets to include.
     * @default ['latin']
     * @example ['latin', 'latin-ext', 'cyrillic']
     */
    subsets?: readonly GoogleFontSubset<TFamily>[]

    /**
     * Font display strategy.
     * @default 'swap'
     */
    display?: FontDisplay

    /**
     * Fallback font stack appended after the font family name.
     * @default category-specific system stack
     * @example 'serif'
     * @example 'system-ui, sans-serif'
     */
    fallback?: string

    /**
     * Add a local fallback face (Arial, Times New Roman or Courier New) resized
     * to this font's metrics, so text doesn't jump when the web font loads.
     * @default true
     */
    adjustFallback?: boolean

    /**
     * Preload this family's upright font files, so they start downloading before
     * the stylesheet is parsed. Use it for the one or two fonts visible above the fold.
     * Injected into index.html automatically; frameworks without one can render
     * the links from `vite-plugin-google-fonts/preload`.
     * @default false
     */
    preload?: boolean

    /**
     * Variable axes to include besides weight, each over its full range, such as
     * `['wdth']` for `font-stretch` or `['opsz']` for optical sizes. Each axis makes
     * the font files larger. Only for variable families.
     * @example ['wdth', 'opsz']
     */
    axes?: readonly GoogleFontAxis<TFamily>[]
} &
    ([TOptimize] extends [false]
        ? {
            /**
             * Font weights to include when `optimizeWeights: false`.
             * Use `'variable'` only when the family supports variable fonts.
             * If omitted, the plugin uses a variable font when available and
             * otherwise requests all catalog-supported static weights.
             */
            weights?: FontWeights<TFamily>
        }
        : {
            /**
             * Static weights to keep in builds even when the source scan doesn't find them,
             * such as weights in class names built at runtime (`font-${weight}`).
             * @example [500, 800]
             */
            includeWeights?: readonly GoogleFontWeight<TFamily>[]
        })

export type FontMap<TOptimize extends boolean = false> = Partial<{
    [K in GoogleFontFamily]: FontFamilyOptions<K, TOptimize>
}>

interface SharedPluginOptions {
    /**
     * Also write the generated stylesheet to this path, relative to the Vite root,
     * and import that file instead of `vite-plugin-google-fonts/fonts.css`.
     * Useful for editor tooling such as Tailwind CSS IntelliSense, which cannot
     * see the stylesheet in `node_modules/.cache`. The file can be committed or gitignored.
     * @example 'src/fonts.css'
     */
    output?: string
}

export type GoogleFontsPluginOptions = SharedPluginOptions & (
    | {
        /**
         * During build, limit static downloads to weights found in the project.
         * @default true
         */
        optimizeWeights?: true
        fonts: FontMap<true>
    }
    | {
        /**
         * Disable automatic static-weight optimization and control weights manually.
         */
        optimizeWeights: false
        fonts: FontMap<false>
    }
)
