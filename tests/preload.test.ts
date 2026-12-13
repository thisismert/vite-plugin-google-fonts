import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { IndexHtmlTransformContext } from 'vite'
import { createPreloadModule, createPreloadTags } from '../src/preload.js'

const root = path.resolve('/project')
const fontFile = path.join(root, 'node_modules/.cache/google-fonts/fonts/inter-latin-abc.woff2')

describe('createPreloadTags', () => {
    it('uses dev server URLs while serving', () => {
        const tags = createPreloadTags([fontFile], root, '/', {
            path: '/index.html',
            filename: path.join(root, 'index.html'),
        } as IndexHtmlTransformContext)

        expect(tags).toEqual([
            {
                tag: 'link',
                attrs: {
                    rel: 'preload',
                    href: '/node_modules/.cache/google-fonts/fonts/inter-latin-abc.woff2',
                    as: 'font',
                    type: 'font/woff2',
                    crossorigin: '',
                },
                injectTo: 'head-prepend',
            },
        ])
    })

    it('uses /@fs/ for files outside the root', () => {
        const outside = path.resolve('/elsewhere/fonts/a.woff2')
        const [tag] = createPreloadTags([outside], root, '/app/', {
            path: '/index.html',
        } as IndexHtmlTransformContext)

        expect(tag.attrs?.href).toBe(`/app/@fs/${outside.split(path.sep).join('/').replace(/^\//, '')}`)
    })

    it('uses the emitted asset names in builds and skips inlined files', () => {
        const bundle = {
            'assets/inter-latin-abc-Xy12.woff2': {
                type: 'asset',
                fileName: 'assets/inter-latin-abc-Xy12.woff2',
                originalFileNames: ['node_modules/.cache/google-fonts/fonts/inter-latin-abc.woff2'],
            },
        } as unknown as IndexHtmlTransformContext['bundle']
        const inlined = path.join(root, 'node_modules/.cache/google-fonts/fonts/tiny.woff2')

        const absolute = createPreloadTags([fontFile, inlined], root, '/', {
            path: '/index.html',
            bundle,
        } as IndexHtmlTransformContext)
        const relative = createPreloadTags([fontFile], root, './', {
            path: '/nested/page.html',
            bundle,
        } as IndexHtmlTransformContext)

        expect(absolute.map((tag) => tag.attrs?.href)).toEqual(['/assets/inter-latin-abc-Xy12.woff2'])
        expect(relative[0].attrs?.href).toBe('../assets/inter-latin-abc-Xy12.woff2')
    })
})

describe('createPreloadModule', () => {
    it('imports each file as a URL and drops inlined data URLs', async () => {
        const code = createPreloadModule([fontFile, `${root}/b.woff2`])

        expect(code).toContain(
            `import f0 from ${JSON.stringify(`${fontFile.split(path.sep).join('/')}?url`)}`,
        )

        // Evaluate the module with its imports replaced by URLs.
        const body = code
            .replace(/^import f0 .*$/m, 'const f0 = "/assets/a.woff2"')
            .replace(/^import f1 .*$/m, 'const f1 = "data:font/woff2;base64,AAAA"')
            .replace(/^export default .*$/m, '')
            .replace(/^export const /gm, 'const ')
        const module = new Function(`${body}; return { preloadLinks, preloadHtml }`)() as {
            preloadLinks: unknown[]
            preloadHtml: string
        }

        expect(module.preloadLinks).toEqual([
            { rel: 'preload', href: '/assets/a.woff2', as: 'font', type: 'font/woff2', crossOrigin: 'anonymous' },
        ])
        expect(module.preloadHtml).toBe(
            '<link rel="preload" href="/assets/a.woff2" as="font" type="font/woff2" crossorigin>',
        )
    })
})
