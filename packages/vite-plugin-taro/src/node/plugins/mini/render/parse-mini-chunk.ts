import type { Program } from '@oxc-project/types'
import { parseSync } from 'vite'
import type { AstTransformResult } from '../../../utils/transform.ts'

/** The render hook consumes the input program locally and returns only code and map to Rolldown. */
export type RenderedMiniChunk = Readonly<AstTransformResult & { sourceProgram: Program }>

/** Both renderers analyze the original ESM before their range edits lower it to Mini Program JavaScript. */
export function parseMiniChunk(code: string, filename: string): Program {
    const { program, errors } = parseSync(filename, code)
    if (errors.length > 0) {
        const diagnostics = errors.map((error) => error.message).join('; ')
        throw new Error(`Failed to parse ${filename} with Oxc: ${diagnostics}`)
    }
    return program
}
