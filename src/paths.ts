import fs from 'node:fs'
import path from 'node:path'

/** Where the generated stylesheet goes when `output` is not set, relative to the Vite root. */
export const DEFAULT_OUTPUT = 'src/fonts.css'
export const FONTS_DIR_NAME = 'fonts'

/** The nearest directory at or above `root` that has a package.json, like Vite's own cache directory. */
function findPackageRoot(root: string): string {
    let current = path.resolve(root)

    while (true) {
        if (fs.existsSync(path.join(current, 'package.json'))) {
            return current
        }

        const parent = path.dirname(current)
        if (parent === current) {
            return path.resolve(root)
        }

        current = parent
    }
}

/** Where downloaded fonts and cached Google Fonts CSS live: `<package>/node_modules/.cache/google-fonts`. */
export function resolveCacheDir(root: string): string {
    return path.join(findPackageRoot(root), 'node_modules', '.cache', 'google-fonts')
}

export function toPosixPath(value: string): string {
    return value.split(path.sep).join('/')
}

/** The url() prefix that points from a stylesheet at `cssFilePath` to the font files in `fontsDir`. */
export function relativeFontPath(cssFilePath: string, fontsDir: string): string {
    const relativePath = toPosixPath(path.relative(path.dirname(cssFilePath), fontsDir))

    if (!relativePath) {
        return './'
    }

    return relativePath.startsWith('.') ? `${relativePath}/` : `./${relativePath}/`
}
