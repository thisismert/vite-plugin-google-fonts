import path from 'node:path'
import type { HtmlTagDescriptor, IndexHtmlTransformContext } from 'vite'
import { toPosixPath } from './paths.js'

export const PRELOAD_IMPORT = 'vite-plugin-google-fonts/preload'
export const RESOLVED_PRELOAD_ID = '\0vite-plugin-google-fonts/preload'

const FONT_TYPES: Record<string, string> = {
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.ttf': 'font/ttf',
    '.otf': 'font/otf',
}

function fontType(filePath: string): string {
    return FONT_TYPES[path.extname(filePath).toLowerCase()] ?? 'font/woff2'
}

function preloadTag(href: string, filePath: string): HtmlTagDescriptor {
    return {
        tag: 'link',
        attrs: {
            rel: 'preload',
            href,
            as: 'font',
            type: fontType(filePath),
            crossorigin: '',
        },
        injectTo: 'head-prepend',
    }
}

function joinBase(base: string, urlPath: string): string {
    return `${base.replace(/\/$/, '')}/${urlPath.replace(/^\//, '')}`
}

/** The URL the dev server serves a file at. */
function devUrl(root: string, base: string, filePath: string): string {
    const relative = toPosixPath(path.relative(root, filePath))
    const urlPath = relative.startsWith('..') || path.isAbsolute(relative)
        ? `/@fs/${toPosixPath(filePath).replace(/^\//, '')}`
        : `/${relative}`

    return joinBase(base, urlPath)
}

/** Finds the emitted asset Vite built from a font file. */
function findEmittedAsset(
    bundle: NonNullable<IndexHtmlTransformContext['bundle']>,
    root: string,
    filePath: string,
): string | undefined {
    const relative = toPosixPath(path.relative(root, filePath))
    const absolute = toPosixPath(filePath)
    const baseName = path.basename(filePath)

    for (const output of Object.values(bundle)) {
        if (output.type !== 'asset') {
            continue
        }

        const asset = output as typeof output & {
            originalFileNames?: readonly string[]
            names?: readonly string[]
            name?: string
        }
        const originals = asset.originalFileNames ?? []
        if (originals.some((name) => name === relative || name === absolute)) {
            return asset.fileName
        }

        const names = asset.names ?? (asset.name ? [asset.name] : [])
        if (originals.length === 0 && names.includes(baseName)) {
            return asset.fileName
        }
    }

    return undefined
}

/** Preload tags for index.html, with the dev server's URLs or the built assets' file names. */
export function createPreloadTags(
    files: readonly string[],
    root: string,
    base: string,
    context: IndexHtmlTransformContext,
): HtmlTagDescriptor[] {
    if (!context.bundle) {
        return files.map((file) => preloadTag(devUrl(root, base, file), file))
    }

    const relativeBase = base === '' || base.startsWith('.')
    const tags: HtmlTagDescriptor[] = []

    for (const file of files) {
        // Files under build.assetsInlineLimit are inlined into the CSS and have nothing to preload.
        const fileName = findEmittedAsset(context.bundle, root, file)
        if (!fileName) {
            continue
        }

        const href = relativeBase
            ? path.posix.relative(path.posix.dirname(context.path), `/${fileName}`)
            : joinBase(base, fileName)
        tags.push(preloadTag(href, file))
    }

    return tags
}

/**
 * Code for `vite-plugin-google-fonts/preload`. Each file is imported with `?url`,
 * which gives the same URL in client and server builds, so frameworks can render
 * the links during SSR.
 */
export function createPreloadModule(files: readonly string[]): string {
    const imports = files.map(
        (file, index) => `import f${index} from ${JSON.stringify(`${toPosixPath(file)}?url`)}`,
    )
    const entries = files.map(
        (file, index) => `[f${index}, ${JSON.stringify(fontType(file))}]`,
    )

    return `${imports.join('\n')}
const files = [${entries.join(', ')}].filter(([href]) => !href.startsWith('data:'))
export const preloadLinks = files.map(([href, type]) => ({ rel: 'preload', href, as: 'font', type, crossOrigin: 'anonymous' }))
export const preloadHtml = files.map(([href, type]) => '<link rel="preload" href="' + href + '" as="font" type="' + type + '" crossorigin>').join('')
export default preloadLinks
`
}
