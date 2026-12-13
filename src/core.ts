import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { googleFontCatalog } from './generated/font-catalog.js'
import {
    isGoogleFontFamily,
    type GoogleFontFamily,
    type GoogleFontsPluginOptions,
} from './types.js'
import {
    buildGoogleFontsUrl,
    downloadFontFile,
    extractFontFileUrls,
    fetchGoogleFontCSS,
} from './fetch.js'
import { FONTS_DIR_NAME, GENERATED_HEADER } from './paths.js'
import { createFallbackFace } from './fallback.js'

const FAMILIES_DIR_NAME = 'families'
const CACHE_VERSION = 2
const KEPT_ENTRIES_PER_FAMILY = 3
const UNREFERENCED_FILE_GRACE_MS = 10 * 60 * 1000
/** Requests to Google Fonts in flight at once, across all families. */
const MAX_CONCURRENT_REQUESTS = 8

type Limit = <T>(task: () => Promise<T>) => Promise<T>

/** Runs at most `concurrency` tasks at a time, in the order they were queued. */
export function createLimit(concurrency: number): Limit {
    let active = 0
    const queue: Array<() => void> = []

    const next = () => {
        active--
        queue.shift()?.()
    }

    return <T>(task: () => Promise<T>) =>
        new Promise<T>((resolve, reject) => {
            const run = () => {
                active++
                task().then(resolve, reject).finally(next)
            }

            if (active < concurrency) {
                run()
            } else {
                queue.push(run)
            }
        })
}
const FONT_DISPLAY_VALUES = new Set([
    'auto',
    'block',
    'swap',
    'fallback',
    'optional',
])
const CATEGORY_FALLBACKS: Record<string, string> = {
    'sans-serif': 'system-ui, sans-serif',
    serif: 'ui-serif, serif',
    monospace: 'ui-monospace, monospace',
}

interface RuntimeFontFamilyOptions {
    variable?: string
    weights?: readonly number[] | 'variable'
    includeWeights?: readonly number[]
    axes?: readonly string[]
    styles?: readonly string[]
    subsets?: readonly string[]
    display?: string
    fallback?: string
    adjustFallback?: boolean
    preload?: boolean
}

interface FontMetadata {
    family: string
    weights: readonly number[]
    styles: readonly string[]
    subsets: readonly string[]
    category: string
    variable: boolean
    axes?: Readonly<Record<string, readonly [number, number]>>
}

interface ResolvedFamily {
    family: GoogleFontFamily
    familyName: string
    slug: string
    weights: readonly string[]
    weightRange?: string
    axisRanges?: Readonly<Record<string, string>>
    styles: readonly string[]
    subsets: readonly string[]
    display: string
    variable?: string
    fallback: string
    category: string
    adjustFallback: boolean
    preload: boolean
}

export interface DownloadedFamily {
    /** Catalog key, such as `JetBrains_Mono`. */
    key: string
    family: string
    slug: string
    css: string
    variable?: string
    fallback: string
    category: string
    adjustFallback: boolean
    preload: boolean
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}

function createError(message: string, cause: unknown): Error {
    return new Error(message, { cause })
}

function cleanupDownloadedFiles(filePaths: readonly string[]): void {
    for (const filePath of filePaths) {
        try {
            fs.unlinkSync(filePath)
        } catch {
            // Cleanup is best effort after a failed download.
        }
    }
}

function formatAllowedValues(values: readonly (string | number)[]): string {
    return values.map(String).join(', ')
}

function assertArrayOption(
    family: string,
    optionName: string,
    value: unknown,
): asserts value is unknown[] {
    if (!Array.isArray(value) || value.length === 0) {
        throw new Error(
            `Font family "${family}" expects "${optionName}" to be a non-empty array.`,
        )
    }
}

function validateFamilyOptions(
    family: GoogleFontFamily,
    rawOptions: unknown,
    optimizeWeights: boolean,
): void {
    if (rawOptions === undefined) {
        return
    }

    if (
        typeof rawOptions !== 'object' ||
        rawOptions === null ||
        Array.isArray(rawOptions)
    ) {
        throw new Error(`Font family "${family}" expects an options object.`)
    }

    const config = rawOptions as RuntimeFontFamilyOptions
    const metadata = googleFontCatalog[family] as FontMetadata

    if (
        config.variable !== undefined &&
        (typeof config.variable !== 'string' ||
            !/^--[^\s;{}]+$/.test(config.variable))
    ) {
        throw new Error(
            `Font family "${family}" expects "variable" to be a valid CSS custom property name.`,
        )
    }

    if (
        config.display !== undefined &&
        (typeof config.display !== 'string' ||
            !FONT_DISPLAY_VALUES.has(config.display))
    ) {
        throw new Error(
            `Font family "${family}" expects "display" to be one of: ${formatAllowedValues([...FONT_DISPLAY_VALUES])}.`,
        )
    }

    if (
        config.fallback !== undefined &&
        (typeof config.fallback !== 'string' || !config.fallback.trim())
    ) {
        throw new Error(
            `Font family "${family}" expects "fallback" to be a non-empty string.`,
        )
    }

    if (
        config.adjustFallback !== undefined &&
        typeof config.adjustFallback !== 'boolean'
    ) {
        throw new Error(
            `Font family "${family}" expects "adjustFallback" to be a boolean.`,
        )
    }

    if (config.preload !== undefined && typeof config.preload !== 'boolean') {
        throw new Error(
            `Font family "${family}" expects "preload" to be a boolean.`,
        )
    }

    if (config.styles !== undefined) {
        assertArrayOption(family, 'styles', config.styles)

        for (const style of config.styles) {
            if (
                typeof style !== 'string' ||
                !metadata.styles.includes(style)
            ) {
                throw new Error(
                    `Font family "${family}" does not support style "${String(style)}". Supported styles: ${formatAllowedValues(metadata.styles)}.`,
                )
            }
        }
    }

    if (config.subsets !== undefined) {
        assertArrayOption(family, 'subsets', config.subsets)

        for (const subset of config.subsets) {
            if (
                typeof subset !== 'string' ||
                !metadata.subsets.includes(subset)
            ) {
                throw new Error(
                    `Font family "${family}" does not support subset "${String(subset)}". Supported subsets: ${formatAllowedValues(metadata.subsets)}.`,
                )
            }
        }
    }

    if (config.axes !== undefined) {
        const available = Object.keys(metadata.axes ?? {}).filter((tag) => tag !== 'wght')
        if (available.length === 0) {
            throw new Error(
                `Font family "${family}" has no variable axes besides weight.`,
            )
        }

        assertArrayOption(family, 'axes', config.axes)
        for (const tag of config.axes) {
            if (typeof tag !== 'string' || !available.includes(tag)) {
                throw new Error(
                    `Font family "${family}" does not have the variable axis "${String(tag)}". Available axes: ${formatAllowedValues(available)}.`,
                )
            }
        }

        if (!optimizeWeights && config.weights !== undefined && config.weights !== 'variable') {
            throw new Error(
                `Font family "${family}" can only use "axes" with the variable font; remove "weights" or set it to 'variable'.`,
            )
        }
    }

    if (config.includeWeights !== undefined) {
        if (!optimizeWeights) {
            throw new Error(
                `Font family "${family}" cannot specify "includeWeights" while "optimizeWeights" is disabled; list every weight in "weights" instead.`,
            )
        }

        assertArrayOption(family, 'includeWeights', config.includeWeights)
        assertSupportedWeights(family, metadata, config.includeWeights)
    }

    if (config.weights === undefined) {
        return
    }

    if (!optimizeWeights) {
        if (config.weights === 'variable') {
            if (!metadata.variable) {
                throw new Error(
                    `Font family "${family}" does not support variable weights.`,
                )
            }
            return
        }

        assertArrayOption(family, 'weights', config.weights)
        assertSupportedWeights(family, metadata, config.weights)
        return
    }

    throw new Error(
        `Font family "${family}" cannot specify "weights" while "optimizeWeights" is enabled. Use "includeWeights" to add weights the scan can't find.`,
    )
}

function assertSupportedWeights(
    family: string,
    metadata: FontMetadata,
    weights: readonly unknown[],
): void {
    for (const weight of weights) {
        if (
            typeof weight !== 'number' ||
            !Number.isInteger(weight) ||
            !metadata.weights.includes(weight)
        ) {
            throw new Error(
                `Font family "${family}" does not support weight "${String(weight)}". Supported weights: ${formatAllowedValues(metadata.weights)}.`,
            )
        }
    }
}

export function validateGoogleFontsOptions(
    options: GoogleFontsPluginOptions,
): void {
    if (!options || typeof options !== 'object') {
        throw new Error('Google Fonts options must be an object.')
    }

    if (options.optimizeWeights !== undefined && options.optimizeWeights !== false && options.optimizeWeights !== true) {
        throw new Error('"optimizeWeights" must be a boolean.')
    }

    if (
        options.output !== undefined &&
        (typeof options.output !== 'string' || !/\.css$/i.test(options.output.trim()))
    ) {
        throw new Error('"output" must be a path to a .css file.')
    }

    if (
        !options.fonts ||
        typeof options.fonts !== 'object' ||
        Array.isArray(options.fonts)
    ) {
        throw new Error('Google Fonts options must include a fonts object.')
    }

    const optimizeWeights = options.optimizeWeights !== false

    for (const [familyName, familyOptions] of Object.entries(options.fonts)) {
        if (!isGoogleFontFamily(familyName)) {
            throw new Error(`Unknown Google font family "${familyName}".`)
        }

        validateFamilyOptions(
            familyName,
            familyOptions,
            optimizeWeights,
        )
    }
}

function defaultStyle(family: GoogleFontFamily): string {
    const styles = (googleFontCatalog[family] as FontMetadata).styles
    return styles.includes('normal') ? 'normal' : styles[0]
}

function defaultSubset(family: GoogleFontFamily): string {
    const subsets = (googleFontCatalog[family] as FontMetadata).subsets
    return subsets.includes('latin') ? 'latin' : subsets[0]
}

function variableWeightRange(family: GoogleFontFamily): string {
    const metadata = googleFontCatalog[family] as FontMetadata
    const axis = metadata.axes?.wght
    if (axis) {
        return `${axis[0]}..${axis[1]}`
    }
    return `${Math.min(...metadata.weights)}..${Math.max(...metadata.weights)}`
}

function axisRanges(
    family: GoogleFontFamily,
    tags: readonly string[] | undefined,
): Record<string, string> | undefined {
    const axes = (googleFontCatalog[family] as FontMetadata).axes
    if (!tags?.length || !axes) {
        return undefined
    }

    return Object.fromEntries(
        [...new Set(tags)].sort().map((tag) => [tag, `${axes[tag][0]}..${axes[tag][1]}`]),
    )
}

function toSlug(family: string): string {
    return family
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
}

function contentHash(content: Buffer): string {
    return crypto.createHash('sha256').update(content).digest('hex').slice(0, 8)
}

function resolveFamily(
    family: GoogleFontFamily,
    rawOptions: unknown,
    optimizeWeights: boolean,
    usedStaticWeights: readonly string[] | undefined,
): ResolvedFamily {
    const config = (rawOptions ?? {}) as RuntimeFontFamilyOptions
    const metadata = googleFontCatalog[family] as FontMetadata
    const familyName = metadata.family
    const explicitWeights = config.weights

    let weights: readonly string[]
    if (explicitWeights === 'variable') {
        weights = ['variable']
    } else if (explicitWeights) {
        weights = [...new Set(explicitWeights)].map(String)
    } else if (metadata.variable) {
        weights = ['variable']
    } else {
        // Without scan results (dev, or optimization off) every weight is used.
        const detectedWeights = optimizeWeights && usedStaticWeights
            ? [
                ...new Set(
                    [
                        ...usedStaticWeights,
                        ...(config.includeWeights ?? []).map(String),
                    ].filter((weight) =>
                        metadata.weights.includes(Number(weight)),
                    ),
                ),
            ].sort((a, b) => Number(a) - Number(b))
            : []

        weights = detectedWeights.length > 0
            ? detectedWeights
            : metadata.weights.map(String)
    }

    const styles = config.styles?.length
        ? [...config.styles]
        : [defaultStyle(family)]
    const subsets = config.subsets?.length
        ? [...config.subsets]
        : [defaultSubset(family)]

    return {
        family,
        familyName,
        slug: toSlug(familyName),
        weights,
        weightRange: weights.includes('variable')
            ? variableWeightRange(family)
            : undefined,
        axisRanges: weights.includes('variable')
            ? axisRanges(family, config.axes)
            : undefined,
        styles,
        subsets,
        display: config.display ?? 'swap',
        variable: config.variable,
        fallback:
            config.fallback ??
            (CATEGORY_FALLBACKS[metadata.category] ?? 'sans-serif'),
        category: metadata.category,
        adjustFallback: config.adjustFallback !== false,
        preload: config.preload === true,
    }
}

function extractReferencedLocalFiles(css: string): string[] {
    const fileNames = new Set<string>()
    const regex = /__FONT_PATH__([^)'"\s;]+)/g
    let match: RegExpExecArray | null

    while ((match = regex.exec(css)) !== null) {
        fileNames.add(match[1])
    }

    return [...fileNames]
}

function hasAllCachedFiles(fontsDir: string, files: readonly string[]): boolean {
    return files.every((file) => fs.existsSync(path.join(fontsDir, file)))
}

interface CacheEntry {
    slug: string
    lastUsed: number
}

interface CacheManifest {
    version: number
    entries: Record<string, CacheEntry>
}

function readCacheManifest(filePath: string): CacheManifest {
    const empty: CacheManifest = { version: CACHE_VERSION, entries: {} }

    try {
        const value: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'))
        if (
            !value ||
            typeof value !== 'object' ||
            (value as CacheManifest).version !== CACHE_VERSION ||
            typeof (value as CacheManifest).entries !== 'object'
        ) {
            return empty
        }

        const entries = Object.fromEntries(
            Object.entries((value as CacheManifest).entries).filter(
                (entry): entry is [string, CacheEntry] =>
                    typeof entry[1]?.slug === 'string' &&
                    typeof entry[1]?.lastUsed === 'number',
            ),
        )

        return { version: CACHE_VERSION, entries }
    } catch {
        return empty
    }
}

function writeFileAtomic(filePath: string, content: string | Buffer): void {
    const temporaryPath = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`
    fs.writeFileSync(temporaryPath, content)
    try {
        fs.renameSync(temporaryPath, filePath)
    } catch (error) {
        fs.rmSync(temporaryPath, { force: true })
        throw error
    }
}

/**
 * Keeps the newest few configurations of each family, so switching between
 * `vite dev` (all weights) and `vite build` (detected weights) or back to an
 * earlier configuration stays offline, and removes font files nothing uses.
 */
function pruneCache(
    manifest: CacheManifest,
    familiesDir: string,
    fontsDir: string,
    usedEntries: ReadonlySet<string>,
): void {
    const bySlug = new Map<string, Array<[string, CacheEntry]>>()
    for (const entry of Object.entries(manifest.entries)) {
        const list = bySlug.get(entry[1].slug) ?? []
        list.push(entry)
        bySlug.set(entry[1].slug, list)
    }

    for (const list of bySlug.values()) {
        // Entries in use count toward the kept ones first, even when another entry has the same timestamp.
        list.sort((a, b) =>
            Number(usedEntries.has(b[0])) - Number(usedEntries.has(a[0])) ||
            b[1].lastUsed - a[1].lastUsed,
        )
        for (const [key] of list.slice(KEPT_ENTRIES_PER_FAMILY)) {
            if (usedEntries.has(key)) {
                continue
            }

            delete manifest.entries[key]
            fs.rmSync(path.join(familiesDir, `${key}.css`), { force: true })
        }
    }

    const referenced = new Set<string>()
    for (const key of Object.keys(manifest.entries)) {
        try {
            const css = fs.readFileSync(path.join(familiesDir, `${key}.css`), 'utf8')
            for (const file of extractReferencedLocalFiles(css)) {
                referenced.add(file)
            }
        } catch {
            delete manifest.entries[key]
        }
    }

    // Files another Vite process is still writing are not in the manifest yet, so only old files are removed.
    const cutoff = Date.now() - UNREFERENCED_FILE_GRACE_MS
    for (const file of safeReadDir(fontsDir)) {
        if (referenced.has(file)) {
            continue
        }

        const filePath = path.join(fontsDir, file)
        try {
            if (fs.statSync(filePath).mtimeMs < cutoff) {
                fs.rmSync(filePath, { force: true })
            }
        } catch {
            // Cleanup is best effort.
        }
    }
}

function safeReadDir(dir: string): string[] {
    try {
        return fs.readdirSync(dir)
    } catch {
        return []
    }
}

/** The most recently used cached configuration of a family whose files are all still there. */
function findCachedConfiguration(
    manifest: CacheManifest,
    slug: string,
    familiesDir: string,
    fontsDir: string,
): { key: string; css: string } | undefined {
    const candidates = Object.entries(manifest.entries)
        .filter(([, entry]) => entry.slug === slug)
        .sort((a, b) => b[1].lastUsed - a[1].lastUsed)

    for (const [key] of candidates) {
        try {
            const css = fs.readFileSync(path.join(familiesDir, `${key}.css`), 'utf8')
            if (hasAllCachedFiles(fontsDir, extractReferencedLocalFiles(css))) {
                return { key, css }
            }
        } catch {
            // Try the next one.
        }
    }

    return undefined
}

function createDownloadedFamily(
    resolved: ResolvedFamily,
    css: string,
): DownloadedFamily {
    return {
        key: resolved.family,
        family: resolved.familyName,
        slug: resolved.slug,
        css,
        variable: resolved.variable,
        fallback: resolved.fallback,
        category: resolved.category,
        adjustFallback: resolved.adjustFallback,
        preload: resolved.preload,
    }
}

interface DownloadedFile {
    originalUrl: string
    localPath: string
    fileName: string
    existed: boolean
}

async function downloadFamily(
    resolved: ResolvedFamily,
    fontsDir: string,
    limit: Limit,
): Promise<string> {
    let cssContent: string
    try {
        const url = buildGoogleFontsUrl(resolved.familyName, {
            weights: resolved.weights,
            styles: resolved.styles,
            display: resolved.display,
            weightRange: resolved.weightRange,
            axisRanges: resolved.axisRanges,
        })
        cssContent = await limit(() => fetchGoogleFontCSS(url))
    } catch (error) {
        throw createError(
            `Failed to fetch CSS for ${resolved.familyName}: ${errorMessage(error)}`,
            error,
        )
    }

    const filteredCSS = filterCSSBySubsets(cssContent, resolved.subsets)
    const fontFiles = extractFontFileUrls(filteredCSS)

    const settled = await Promise.allSettled(
        fontFiles.map((fileInfo) =>
            limit(async (): Promise<DownloadedFile> => {
                const buffer = await downloadFontFile(fileInfo.url)
                const hash = contentHash(buffer)
                const extension =
                    path.extname(new URL(fileInfo.url).pathname) || '.woff2'
                const fileName = `${resolved.slug}-${fileInfo.subset}-${hash}${extension}`
                const localPath = path.join(fontsDir, fileName)
                const existed = fs.existsSync(localPath)

                if (!existed) {
                    writeFileAtomic(localPath, buffer)
                }

                return { originalUrl: fileInfo.url, localPath, fileName, existed }
            }),
        ),
    )

    const downloadedFiles = settled.flatMap((result) =>
        result.status === 'fulfilled' ? [result.value] : [],
    )
    const failedIndex = settled.findIndex((result) => result.status === 'rejected')

    if (failedIndex !== -1) {
        // Waiting for every download first means nothing is written after this cleanup.
        cleanupDownloadedFiles(
            downloadedFiles
                .filter((file) => !file.existed)
                .map((file) => file.localPath),
        )
        const fileInfo = fontFiles[failedIndex]
        const error = (settled[failedIndex] as PromiseRejectedResult).reason
        throw createError(
            `Failed to download font file for ${resolved.familyName} (${fileInfo.subset || 'unknown subset'}): ${fileInfo.url} - ${errorMessage(error)}`,
            error,
        )
    }

    let rewrittenCSS = filteredCSS
    for (const file of downloadedFiles) {
        rewrittenCSS = rewrittenCSS.replaceAll(
            file.originalUrl,
            `__FONT_PATH__${file.fileName}`,
        )
    }

    return rewrittenCSS
}

export async function processAllFonts(
    options: GoogleFontsPluginOptions,
    cacheDir: string,
    log: (message: string) => void,
    context: {
        usedStaticWeights?: readonly string[]
        /** Defaults to `log`. */
        warn?: (message: string) => void
    } = {},
): Promise<DownloadedFamily[]> {
    const fontsDir = path.join(cacheDir, FONTS_DIR_NAME)
    const familiesDir = path.join(cacheDir, FAMILIES_DIR_NAME)
    const manifestFile = path.join(cacheDir, 'meta.json')

    fs.mkdirSync(fontsDir, { recursive: true })
    fs.mkdirSync(familiesDir, { recursive: true })

    const manifest = readCacheManifest(manifestFile)
    const optimizeWeights = options.optimizeWeights !== false
    const families = Object.entries(options.fonts) as Array<
        [string, RuntimeFontFamilyOptions | undefined]
    >
    const usedEntries = new Set<string>()
    const limit = createLimit(MAX_CONCURRENT_REQUESTS)

    // Families download in parallel; the shared limit keeps the number of open requests down.
    const results = await Promise.all(families.map(async ([familyName, familyOptions]) => {
        const family = familyName as GoogleFontFamily
        const resolved = resolveFamily(
            family,
            familyOptions,
            optimizeWeights,
            context.usedStaticWeights,
        )
        const configHash = crypto
            .createHash('sha256')
            .update(
                // Only what changes the downloaded files; options such as preload don't need a new download.
                JSON.stringify({
                    cacheVersion: CACHE_VERSION,
                    family: resolved.familyName,
                    weights: resolved.weights,
                    weightRange: resolved.weightRange,
                    axisRanges: resolved.axisRanges,
                    styles: resolved.styles,
                    subsets: resolved.subsets,
                    display: resolved.display,
                }),
            )
            .digest('hex')
            .slice(0, 12)
        const entryKey = `${resolved.slug}-${configHash}`
        const cssFile = path.join(familiesDir, `${entryKey}.css`)
        usedEntries.add(entryKey)

        let css: string | undefined
        if (fs.existsSync(cssFile)) {
            const cached = fs.readFileSync(cssFile, 'utf8')

            if (hasAllCachedFiles(fontsDir, extractReferencedLocalFiles(cached))) {
                css = cached
            } else {
                log(
                    `${resolved.familyName}: cached font files are missing; downloading them again`,
                )
            }
        }

        if (css === undefined) {
            try {
                css = await downloadFamily(resolved, fontsDir, limit)
            } catch (error) {
                const fallback = findCachedConfiguration(
                    manifest,
                    resolved.slug,
                    familiesDir,
                    fontsDir,
                )
                if (!fallback) {
                    log(errorMessage(error))
                    throw error
                }

                // Not stored under this configuration's key, so the next start with a connection downloads it.
                usedEntries.add(fallback.key)
                ;(context.warn ?? log)(
                    `${errorMessage(error)}. Using ${resolved.familyName} from an earlier configuration in the cache instead; its weights, styles or subsets may differ.`,
                )
                return createDownloadedFamily(resolved, fallback.css)
            }
            writeFileAtomic(cssFile, css)
        }

        manifest.entries[entryKey] = { slug: resolved.slug, lastUsed: Date.now() }
        return createDownloadedFamily(resolved, css)
    }))

    // Other Vite processes may have added entries since this one read the manifest.
    const latest = readCacheManifest(manifestFile)
    manifest.entries = { ...latest.entries, ...manifest.entries }
    pruneCache(manifest, familiesDir, fontsDir, usedEntries)
    writeFileAtomic(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`)
    return results
}

function filterCSSBySubsets(css: string, subsets: readonly string[]): string {
    const parts = css.split(/\/\*\s*([a-z-]+)\s*\*\//)
    if (parts.length <= 1) {
        return css
    }

    const blocks: string[] = []
    for (let index = 1; index < parts.length; index += 2) {
        const subset = parts[index].trim()
        const block = parts[index + 1]

        if (block && subsets.includes(subset)) {
            blocks.push(`/* ${subset} */\n${block}`)
        }
    }

    return blocks.length > 0 ? blocks.join('\n') : css
}

export function generateFontCSS(
    downloadedFamilies: readonly DownloadedFamily[],
    fontPath: string,
    includeTailwindTheme = false,
): string {
    const sections = [
        GENERATED_HEADER,
        ...downloadedFamilies.map((family) =>
            family.css.replaceAll('__FONT_PATH__', fontPath),
        ),
    ]
    const variables = new Map<string, string>()
    const themeVariables = new Set<string>()

    for (const family of downloadedFamilies) {
        const fallbackFace = family.adjustFallback
            ? createFallbackFace(family.key, family.family, family.category)
            : undefined
        if (fallbackFace) {
            sections.push(fallbackFace.css)
        }

        const value = fallbackFace
            ? `'${family.family}', '${fallbackFace.family}', ${family.fallback}`
            : `'${family.family}', ${family.fallback}`
        if (family.variable && !variables.has(family.variable)) {
            variables.set(family.variable, value)
        }
        if (family.variable) {
            themeVariables.add(family.variable)
        }

        const canonicalVariable = `--font-${family.slug}`
        if (!variables.has(canonicalVariable)) {
            variables.set(canonicalVariable, value)
        }
    }

    if (variables.size > 0) {
        const declarations = [...variables]
            .map(([name, value]) => `  ${name}: ${value};`)
            .join('\n')
        sections.push(`:root {\n${declarations}\n}`)

        if (includeTailwindTheme && themeVariables.size > 0) {
            const themeDeclarations = [...themeVariables]
                .map((name) => `  ${name}: var(${name});`)
                .join('\n')
            sections.push(`@theme inline {\n${themeDeclarations}\n}`)
        }
    }

    return `${sections.join('\n\n')}\n`
}

/**
 * The cached font files worth preloading for a family: those of its upright
 * faces (or every face, for italic-only families), in every requested subset and weight.
 */
export function getPreloadFiles(family: DownloadedFamily): string[] {
    const faces = [...family.css.matchAll(/@font-face\s*\{[^}]*\}/g)].map((match) => ({
        italic: /font-style:\s*italic/.test(match[0]),
        files: extractReferencedLocalFiles(match[0]),
    }))
    const upright = faces.filter((face) => !face.italic)
    const selected = upright.length > 0 ? upright : faces

    return [...new Set(selected.flatMap((face) => face.files))]
}
