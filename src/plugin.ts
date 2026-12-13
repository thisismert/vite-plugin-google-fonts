import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { type Plugin, type ResolvedConfig } from 'vite'
import { googleFontCatalog } from './generated/font-catalog.js'
import type {
    GoogleFontFamily,
    GoogleFontsPluginOptions,
} from './types.js'
import {
    generateFontCSS,
    getPreloadFiles,
    processAllFonts,
    validateGoogleFontsOptions,
} from './core.js'
import {
    detectUsedStaticWeights,
    hasSourceReference,
    hasStylesheetImport,
} from './weights.js'
import {
    PRELOAD_IMPORT,
    RESOLVED_PRELOAD_ID,
    createPreloadModule,
    createPreloadTags,
} from './preload.js'
import {
    DEFAULT_OUTPUT,
    FONTS_DIR_NAME,
    GENERATED_HEADER,
    relativeFontPath,
    resolveCacheDir,
    toPosixPath,
} from './paths.js'

const resolveFromPlugin = createRequire(import.meta.url)
const PLACEHOLDER_CSS = `${GENERATED_HEADER}\n`

/** Tailwind's `@theme` only exists from v4 on; v3 would pass it through as unknown CSS. */
function hasTailwindV4(root: string): boolean {
    try {
        const packageJsonPath = resolveFromPlugin.resolve(
            'tailwindcss/package.json',
            { paths: [root] },
        )
        const { version } = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8')) as {
            version?: string
        }
        return Number.parseInt(version ?? '', 10) >= 4
    } catch {
        return false
    }
}

/** Writes through a temporary file, and skips the write when nothing changed so watchers stay quiet. Returns whether it wrote. */
function writeIfChanged(filePath: string, content: string): boolean {
    try {
        if (fs.readFileSync(filePath, 'utf8') === content) {
            return false
        }
    } catch {
        // Missing files are written below.
    }

    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
    fs.writeFileSync(temporaryPath, content)
    try {
        fs.renameSync(temporaryPath, filePath)
    } catch (error) {
        fs.rmSync(temporaryPath, { force: true })
        throw error
    }
    return true
}

/**
 * A dev server nobody browses: no HMR and no websocket. Frameworks start one during their own build
 * (Astro's sync step does), and it should produce the same stylesheet as the build that follows.
 */
function isDevServer(config: ResolvedConfig): boolean {
    return config.command === 'serve' && !(config.server.hmr === false && config.server.ws === false)
}

function hasHtmlEntry(config: ResolvedConfig): boolean {
    if (fs.existsSync(path.join(config.root, 'index.html'))) {
        return true
    }

    // Other plugins (Cloudflare's, for one) add non-HTML inputs for their own environments, so any HTML input counts.
    const inputs = [config.build, config.environments?.client?.build].flatMap((build) => {
        const input = (build as { rollupOptions?: { input?: unknown } } | undefined)?.rollupOptions?.input
        return typeof input === 'string'
            ? [input]
            : Array.isArray(input)
                ? input
                : Object.values(input ?? {})
    })

    return inputs.some((entry) => typeof entry === 'string' && entry.endsWith('.html'))
}

function isSvelteKitProject(root: string): boolean {
    if (fs.existsSync(path.join(root, 'index.html'))) {
        return false
    }

    try {
        resolveFromPlugin.resolve('@sveltejs/kit/package.json', { paths: [root] })
        return true
    } catch {
        return false
    }
}

function hasStaticFontFamily(fonts: GoogleFontsPluginOptions['fonts']): boolean {
    return Object.keys(fonts).some((family) => {
        const metadata = googleFontCatalog[family as GoogleFontFamily]
        return metadata?.variable === false
    })
}

export default function googleFonts(
    options: GoogleFontsPluginOptions,
): Plugin[] {
    validateGoogleFontsOptions(options)

    let config!: ResolvedConfig
    let cacheDir = ''
    let stylesheetPath = ''
    let tailwindV4 = false
    let hasShownImportNotice = false
    let hasShownPreloadNotice = false
    let preloadFiles: string[] = []

    const logInfo = (message: string) => {
        config.logger.info(`[google-fonts] ${message}`, { timestamp: true })
    }

    const logWarning = (message: string) => {
        config.logger.warn(`[google-fonts] ${message}`, { timestamp: true })
    }

    async function generate(): Promise<void> {
        const root = config.root
        const fontsDir = path.join(cacheDir, FONTS_DIR_NAME)
        const ignoredPaths = [
            cacheDir,
            path.resolve(root, config.build.outDir),
            stylesheetPath,
        ]
        const shouldScanWeights =
            !isDevServer(config) &&
            options.optimizeWeights !== false &&
            hasStaticFontFamily(options.fonts)
        const usedStaticWeights = shouldScanWeights
            ? detectUsedStaticWeights(root, { ignoredPaths })
            : undefined

        if (usedStaticWeights?.length) {
            logInfo(`Detected static weights: ${usedStaticWeights.join(', ')}`)
        }

        const downloadedFamilies = await processAllFonts(
            options,
            cacheDir,
            logInfo,
            { usedStaticWeights, warn: logWarning },
        )

        preloadFiles = downloadedFamilies
            .filter((family) => family.preload)
            .flatMap((family) => getPreloadFiles(family))
            .map((file) => path.join(fontsDir, file))

        const changed = writeIfChanged(
            stylesheetPath,
            generateFontCSS(
                downloadedFamilies,
                relativeFontPath(stylesheetPath, fontsDir),
                tailwindV4,
            ),
        )
        if (changed) {
            logInfo(`Generated ${toPosixPath(path.relative(root, stylesheetPath))}`)
        }

        if (
            isDevServer(config) &&
            !hasShownImportNotice &&
            !hasStylesheetImport(root, stylesheetPath, { ignoredPaths })
        ) {
            hasShownImportNotice = true
            logWarning(
                `${toPosixPath(path.relative(root, stylesheetPath))} is not imported. Import it from your CSS entry file.`,
            )
        }

        if (
            preloadFiles.length > 0 &&
            !hasShownPreloadNotice &&
            !hasHtmlEntry(config) &&
            !hasSourceReference(root, PRELOAD_IMPORT, { ignoredPaths })
        ) {
            hasShownPreloadNotice = true
            logWarning(
                `"preload" is set, but this project has no index.html to add the links to. Render them in your document head from "${PRELOAD_IMPORT}"; see the README for examples.`,
            )
        }
    }

    const plugin: Plugin = {
        name: 'google-fonts',
        enforce: 'pre',

        config() {
            // The preload module is served by this plugin, so it must not be prebundled or left to Node.
            return {
                optimizeDeps: { exclude: ['vite-plugin-google-fonts'] },
                ssr: { noExternal: ['vite-plugin-google-fonts'] },
            }
        },

        configResolved(resolvedConfig) {
            config = resolvedConfig
            cacheDir = resolveCacheDir(config.root)
            stylesheetPath = path.resolve(config.root, options.output?.trim() || DEFAULT_OUTPUT)
            tailwindV4 = hasTailwindV4(config.root)

            // Anything that resolves the import before buildStart, such as the dependency scanner, still finds a file.
            if (!fs.existsSync(stylesheetPath)) {
                writeIfChanged(stylesheetPath, PLACEHOLDER_CSS)
            }
        },

        async buildStart() {
            logInfo('Loading fonts...')
            await generate()
        },

        resolveId(id) {
            if (id === PRELOAD_IMPORT) {
                return RESOLVED_PRELOAD_ID
            }
        },

        load(id) {
            if (id === RESOLVED_PRELOAD_ID) {
                return createPreloadModule(preloadFiles)
            }
        },

    }

    const htmlPlugin: Plugin = {
        name: 'google-fonts:preload-html',
        // SvelteKit has no index.html and warns about any plugin with this hook; it uses the preload module instead.
        apply: (userConfig) => !isSvelteKitProject(path.resolve(userConfig.root ?? process.cwd())),

        transformIndexHtml: {
            // Runs after Vite has built the assets, so the tags can use their final file names.
            order: 'post',
            handler(_html, context) {
                if (preloadFiles.length === 0) {
                    return
                }

                return createPreloadTags(preloadFiles, config.root, config.base, context)
            },
        },
    }

    return [plugin, htmlPlugin]
}
