import assert from 'node:assert/strict'
import { parseSync } from 'vite'

/**
 * Rolldown assigns session numbers in the full output, not in getModuleInfo(). Read just the
 * compiler's registration before chunk lowering. Never evaluate generated application code.
 */
export function readModuleNumbers(code: string) {
    const start = code.indexOf('__rolldown_runtime__.registerGraph(')
    // Select the complete call even when the graph itself spans multiple lines.
    const end = code.indexOf(');\n', start)
    const { program } = parseSync('graph.js', code.slice(start, end + 1))
    const statement = program.body[0]
    assert(statement.type === 'ExpressionStatement' && statement.expression.type === 'CallExpression')
    const graph = statement.expression.arguments[0]
    assert(graph.type === 'ObjectExpression')
    const { properties } = graph
    function field(name: string) {
        const property = properties.find(
            (item) => item.type === 'Property' && item.key.type === 'Identifier' && item.key.name === name
        )
        assert(property?.type === 'Property')
        return property.value
    }
    const ids = field('ids')
    const nums = field('nums')
    const epoch = field('epoch')
    assert(
        ids.type === 'ArrayExpression' &&
            nums.type === 'ArrayExpression' &&
            epoch.type === 'Literal' &&
            typeof epoch.value === 'number'
    )
    return {
        epoch: epoch.value,
        ids: ids.elements.map((id) => {
            assert(id?.type === 'Literal' && typeof id.value === 'string')
            return id.value
        }),
        nums: nums.elements.map((num) => {
            assert(num?.type === 'Literal' && typeof num.value === 'number')
            return num.value
        })
    }
}
