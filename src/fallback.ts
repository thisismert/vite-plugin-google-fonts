import {
    googleFontMetrics,
    systemFontMetrics,
    type FontMetricsTuple,
} from './generated/font-metrics.js'

/** Fonts installed on nearly every system, each with metric-compatible open alternatives for Linux. */
const SYSTEM_FALLBACKS = {
    'sans-serif': { name: 'Arial', locals: ['Arial', 'Liberation Sans', 'Arimo'] },
    serif: { name: 'Times New Roman', locals: ['Times New Roman', 'Liberation Serif', 'Tinos'] },
    monospace: { name: 'Courier New', locals: ['Courier New', 'Liberation Mono', 'Cousine'] },
} as const

export interface FallbackFace {
    /** The name to put in the font stack right after the web font. */
    family: string
    css: string
}

function percent(value: number): string {
    return `${(value * 100).toFixed(2)}%`
}

/**
 * Builds an `@font-face` that reshapes a local system font to take up the same
 * space as the web font, so text doesn't shift when the web font arrives.
 * Uses the same formula as Capsize and next/font.
 */
export function createFallbackFace(
    familyKey: string,
    familyName: string,
    category: string,
): FallbackFace | undefined {
    const metrics = googleFontMetrics[familyKey]
    if (!metrics) {
        return undefined
    }

    const system =
        SYSTEM_FALLBACKS[category as keyof typeof SYSTEM_FALLBACKS] ??
        SYSTEM_FALLBACKS['sans-serif']
    const systemMetrics = systemFontMetrics[system.name] as FontMetricsTuple

    const [ascent, descent, lineGap, unitsPerEm, xWidthAvg] = metrics
    const [, , , systemUnitsPerEm, systemXWidthAvg] = systemMetrics

    const sizeAdjust = xWidthAvg / unitsPerEm / (systemXWidthAvg / systemUnitsPerEm)
    const adjustedEmSquare = unitsPerEm * sizeAdjust
    const family = `${familyName} Fallback`

    const css = [
        '@font-face {',
        `  font-family: '${family}';`,
        `  src: ${system.locals.map((name) => `local('${name}')`).join(', ')};`,
        `  ascent-override: ${percent(ascent / adjustedEmSquare)};`,
        `  descent-override: ${percent(Math.abs(descent) / adjustedEmSquare)};`,
        `  line-gap-override: ${percent(lineGap / adjustedEmSquare)};`,
        `  size-adjust: ${percent(sizeAdjust)};`,
        '}',
    ].join('\n')

    return { family, css }
}
