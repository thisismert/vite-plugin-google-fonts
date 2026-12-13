export interface PreloadLink {
    rel: 'preload'
    href: string
    as: 'font'
    /** Such as `font/woff2`. */
    type: string
    crossOrigin: 'anonymous'
}

/** Preload links for the fonts that set `preload: true`, for frameworks that render the document head. */
export declare const preloadLinks: PreloadLink[]

/** The same links as an HTML string. */
export declare const preloadHtml: string

export default preloadLinks
