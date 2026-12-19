import assert from 'node:assert/strict'
import type { Argument, Program } from '@oxc-project/types'

/**
 * Rolldown exposes session numbers in the initial chunk's top-level graph registration.
 * Patch factories can contain their own calls, so inspect only direct statements before lowering.
 */
export function readModuleNumbers(program: Program) {
    for (const statement of program.body) {
        if (statement.type !== 'ExpressionStatement' || statement.expression.type !== 'CallExpression') {
            continue
        }
        const { callee } = statement.expression
        if (
            callee.type === 'MemberExpression' &&
            !callee.computed &&
            callee.object.type === 'Identifier' &&
            callee.object.name === '__rolldown_runtime__' &&
            callee.property.type === 'Identifier' &&
            callee.property.name === 'registerGraph'
        ) {
            return readGraphNumbers(statement.expression.arguments[0])
        }
    }
    return undefined
}

function readGraphNumbers(graph: Argument) {
    assert(graph?.type === 'ObjectExpression')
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
