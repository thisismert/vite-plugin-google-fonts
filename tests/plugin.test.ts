import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ResolvedConfig } from 'vite'

vi.mock('../src/fetch.js', async () => {
    const actual = await vi.importActual<typeof import('../src/fetch.js')>(
        '../src/fetch.js',
    )

    return {
        ...actual,
        fetchGoogleFontCSS: vi.fn(),
        downloadFontFile: vi.fn(),
    }
})

import * as fetchApi from '../src/fetch.js'
import googleFontsPlugin from '../src/plugin.js'

let root: string
let cacheDir: string

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'google-fonts-plugin-'))
    fs.writeFileSync(path.join(root, 'package.json'), '{}')
    cacheDir = path.join(root, 'node_modules', '.cache', 'google-fonts')
    vi.clearAllMocks()
    vi.mocked(fetchApi.fetchGoogleFontCSS).mockResolvedValue(
        '/* latin */\n@font-face { src: url(https://example.com/inter.woff2); }',
    )
    vi.mocked(fetchApi.downloadFontFile).mockResolvedValue(
        Buffer.from('font bytes'),
    )
})

afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true })
})

function createConfig(
    command: 'serve' | 'build',
    logger: { info: ReturnType<typeof vi.fn>; warn: ReturnType<typeof vi.fn> },
): ResolvedConfig {
    return {
        root,
        command,
        logger,
        base: '/',
        build: { outDir: 'dist', rollupOptions: {} },
    } as unknown as ResolvedConfig
}

function getHookFunction(
    hook: unknown,
): ((...args: never[]) => unknown) | undefined {
    if (typeof hook === 'function') {
        return hook as (...args: never[]) => unknown
    }

    if (
        hook &&
        typeof hook === 'object' &&
        'handler' in hook &&
        typeof hook.handler === 'function'
    ) {
        return hook.handler as (...args: never[]) => unknown
    }

    return undefined
}

type TestPlugin = ReturnType<typeof googleFontsPlugin>[number]

function runConfig(plugin: TestPlugin): { resolve: { alias: Array<{ find: RegExp; replacement: string }> } } {
    const hook = getHookFunction(plugin.config) as
        | ((config: { root: string }) => unknown)
        | undefined

    if (!hook) {
        throw new Error('Plugin does not define config')
    }

    return hook({ root }) as { resolve: { alias: Array<{ find: RegExp; replacement: string }> } }
}

function resolveConfig(plugin: TestPlugin, config: ResolvedConfig): void {
    runConfig(plugin)
    const hook = getHookFunction(plugin.configResolved) as
        | ((config: ResolvedConfig) => void)
        | undefined

    if (!hook) {
        throw new Error('Plugin does not define configResolved')
    }

    hook(config)
}

async function runBuildStart(
    plugin: TestPlugin,
): Promise<void> {
    const hook = getHookFunction(plugin.buildStart) as
        | (() => void | Promise<void>)
        | undefined

    if (!hook) {
        throw new Error('Plugin does not define buildStart')
    }

    await hook()
}

describe('googleFontsPlugin', () => {
    it('aliases the package import to a stylesheet in the project cache', async () => {
        const logger = { info: vi.fn(), warn: vi.fn() }
        fs.mkdirSync(path.join(root, 'src'), { recursive: true })
        fs.writeFileSync(
            path.join(root, 'src', 'index.css'),
            '@import "vite-plugin-google-fonts/fonts.css";',
        )
        const plugin = googleFontsPlugin({
            fonts: { Inter: { variable: '--font-sans' } },
        })[0]
        const alias = runConfig(plugin).resolve.alias[0]
        resolveConfig(plugin, createConfig('serve', logger))

        await runBuildStart(plugin)

        const generatedPath = path.join(cacheDir, 'fonts.css')
        const generatedCSS = fs.readFileSync(generatedPath, 'utf8')

        expect(alias.find.test('vite-plugin-google-fonts/fonts.css')).toBe(true)
        expect(alias.find.test('vite-plugin-google-fonts/fonts.cssx')).toBe(false)
        expect(alias.replacement).toBe(generatedPath)
        expect(generatedCSS).toContain('url(./fonts/inter-')
        expect(generatedCSS).toContain("--font-sans: 'Inter', 'Inter Fallback', system-ui, sans-serif;")
        expect(generatedCSS).not.toContain('@theme inline')
        expect(fs.existsSync(path.join(cacheDir, 'meta.json'))).toBe(true)
        expect(fs.readdirSync(root).sort()).toEqual(['node_modules', 'package.json', 'src'])
        expect(logger.warn).not.toHaveBeenCalled()
    })

    it('writes the optional output file with paths relative to it', async () => {
        const logger = { info: vi.fn(), warn: vi.fn() }
        fs.mkdirSync(path.join(root, 'src'), { recursive: true })
        fs.writeFileSync(path.join(root, 'src', 'main.ts'), "import './fonts.css'\n")
        const plugin = googleFontsPlugin({
            output: 'src/fonts.css',
            fonts: { Inter: {} },
        })[0]
        resolveConfig(plugin, createConfig('serve', logger))

        await runBuildStart(plugin)

        const outputCSS = fs.readFileSync(path.join(root, 'src', 'fonts.css'), 'utf8')
        expect(outputCSS).toContain('url(../node_modules/.cache/google-fonts/fonts/inter-')
        expect(logger.info).toHaveBeenCalledWith(
            '[google-fonts] Generated src/fonts.css',
            { timestamp: true },
        )
        expect(logger.warn).not.toHaveBeenCalled()

        const { mtimeMs } = fs.statSync(path.join(root, 'src', 'fonts.css'))
        await new Promise((resolve) => setTimeout(resolve, 20))
        await runBuildStart(plugin)
        expect(fs.statSync(path.join(root, 'src', 'fonts.css')).mtimeMs).toBe(mtimeMs)
    })

    it('does not emit the Tailwind theme for Tailwind v3', async () => {
        const tailwindPath = path.join(root, 'node_modules', 'tailwindcss')
        fs.mkdirSync(tailwindPath, { recursive: true })
        fs.writeFileSync(
            path.join(tailwindPath, 'package.json'),
            JSON.stringify({ name: 'tailwindcss', version: '3.4.17' }),
        )
        const plugin = googleFontsPlugin({
            fonts: { Inter: { variable: '--font-sans' } },
        })[0]
        resolveConfig(plugin, createConfig('build', { info: vi.fn(), warn: vi.fn() }))

        await runBuildStart(plugin)

        expect(fs.readFileSync(path.join(cacheDir, 'fonts.css'), 'utf8')).not.toContain('@theme')
    })

    it('emits the Tailwind theme when Tailwind is installed', async () => {
        const logger = { info: vi.fn(), warn: vi.fn() }
        const tailwindPath = path.join(root, 'node_modules', 'tailwindcss')
        fs.mkdirSync(tailwindPath, { recursive: true })
        fs.writeFileSync(
            path.join(tailwindPath, 'package.json'),
            JSON.stringify({ name: 'tailwindcss', version: '4.3.5', main: 'index.js' }),
        )
        fs.writeFileSync(path.join(tailwindPath, 'index.js'), '')

        const plugin = googleFontsPlugin({
            fonts: { Inter: { variable: '--font-sans' } },
        })[0]
        resolveConfig(plugin, createConfig('build', logger))

        await runBuildStart(plugin)

        const generatedCSS = fs.readFileSync(
            path.join(cacheDir, 'fonts.css'),
            'utf8',
        )
        expect(generatedCSS).toContain('@theme inline')
    })

    it('warns once when the generated stylesheet is not imported during dev', async () => {
        const logger = { info: vi.fn(), warn: vi.fn() }
        const plugin = googleFontsPlugin({
            fonts: { Inter: {} },
        })[0]
        resolveConfig(plugin, createConfig('serve', logger))

        await runBuildStart(plugin)
        await runBuildStart(plugin)

        expect(logger.warn).toHaveBeenCalledTimes(1)
        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('vite-plugin-google-fonts/fonts.css'),
            { timestamp: true },
        )
    })

    it('serves the preload module and warns without an index.html', async () => {
        const logger = { info: vi.fn(), warn: vi.fn() }
        fs.mkdirSync(path.join(root, 'src'), { recursive: true })
        fs.writeFileSync(path.join(root, 'src', 'app.css'), '@import "vite-plugin-google-fonts/fonts.css";')
        vi.mocked(fetchApi.fetchGoogleFontCSS).mockResolvedValue(
            '/* latin */\n@font-face { font-style: normal; src: url(https://example.com/inter.woff2); }',
        )
        const plugin = googleFontsPlugin({
            fonts: { Inter: { preload: true }, Roboto: {} },
        })[0]
        resolveConfig(plugin, createConfig('serve', logger))

        await runBuildStart(plugin)

        const resolveId = getHookFunction(plugin.resolveId) as (id: string) => string | undefined
        const load = getHookFunction(plugin.load) as (id: string) => string | undefined
        const id = resolveId('vite-plugin-google-fonts/preload') as string
        const code = load(id) as string

        expect(id).toBe('\0vite-plugin-google-fonts/preload')
        expect(code.match(/^import /gm)).toHaveLength(1)
        expect(code).toContain('/node_modules/.cache/google-fonts/fonts/inter-latin-')
        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('"preload" is set, but this project has no index.html'),
            { timestamp: true },
        )

        // Once the project imports the module, there's nothing to warn about.
        logger.warn.mockClear()
        fs.writeFileSync(path.join(root, 'src', 'head.ts'), "import { preloadLinks } from 'vite-plugin-google-fonts/preload'\n")
        const second = googleFontsPlugin({ fonts: { Inter: { preload: true } } })[0]
        resolveConfig(second, createConfig('serve', logger))
        await runBuildStart(second)
        expect(logger.warn).not.toHaveBeenCalled()
    })

    it('leaves out the index.html hook in SvelteKit projects', () => {
        const [, htmlPlugin] = googleFontsPlugin({ fonts: { Inter: {} } })
        const apply = htmlPlugin.apply as (config: { root: string }) => boolean

        expect(apply({ root })).toBe(true)

        const kitPath = path.join(root, 'node_modules', '@sveltejs', 'kit')
        fs.mkdirSync(kitPath, { recursive: true })
        fs.writeFileSync(path.join(kitPath, 'package.json'), '{"name":"@sveltejs/kit"}')
        expect(apply({ root })).toBe(false)

        // Svelte apps with their own index.html still get the links.
        fs.writeFileSync(path.join(root, 'index.html'), '<html></html>')
        expect(apply({ root })).toBe(true)
    })
})

