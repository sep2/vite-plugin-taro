/** Compile a final Rolldown ES module into a Mini Program SystemJS registration.
 * Analyze module cells and shadowing, rewrite binding uses in place, then assemble link and execute code. */
import type {
    AssignmentTargetMaybeDefault,
    AssignmentTargetRest,
    Expression,
    ImportDeclaration,
    ModuleExportName,
    Node,
    Function as OxcFunction,
    ParamPattern,
    Program,
    VariableDeclaration
} from '@oxc-project/types'
import { isReferenceIdentifier, walk } from 'oxc-walker'
import type { ExistingRawSourceMap } from 'rolldown'
import { parseSync } from 'vite'
import { RolldownMagicString } from '../../../../utils/vite-rolldown.ts'

export type SystemJsOutputFormat = 'system-register' | 'commonjs-registration'
export type SystemJsReferenceKind = 'static' | 'dynamic'

export type TransformSystemJsOptions = Readonly<{
    /** Final JavaScript emitted by Rolldown with ES module syntax still present. */
    code: string
    filename: string
    format: SystemJsOutputFormat
    sourcemap: boolean
    /** Converts physical Rolldown references into the logical IDs used by the Mini capsule registry. */
    resolveReference(reference: string, kind: SystemJsReferenceKind): string
}>

export type TransformSystemJsResult = Readonly<{
    code: string
    map: ExistingRawSourceMap | null
}>

type LexicalBinding = Readonly<{ end: number; immutable: boolean }>
type BindingIdentifier = Extract<Node, { type: 'Identifier' }>
type BindingTarget = AssignmentTargetMaybeDefault | AssignmentTargetRest | ParamPattern
type BindingUse = 'initialize' | 'write' | 'read-write'
type BindingVisitor = (id: BindingIdentifier, shorthand: boolean, initializer: Expression | undefined) => void

type ImportBinding = Readonly<{
    imported: string | null
    local: string
    start: number
}>

type MutableDependency = {
    source: string
    imports: ImportBinding[]
}

/** Module cells, link-time publications, and lexical scopes used by the rewrite and emission stages. */
type ModuleModel = Readonly<{
    bareVariables: ReadonlySet<string>
    dependencies: readonly MutableDependency[]
    exportNamesByLocal: ReadonlyMap<string, readonly string[]>
    functions: readonly OxcFunction[]
    generatedNames: ReturnType<typeof createGeneratedNames>
    hasTopLevelAwait: boolean
    importBindings: ReadonlyMap<string, ImportBinding>
    lexicals: ReadonlyMap<string, LexicalBinding>
    /** Source-ordered module declarations; true denotes an iteration head rather than an initializer statement. */
    moduleVariables: ReadonlyMap<VariableDeclaration, boolean>
    outerBindings: ReadonlySet<string>
    program: Program
    scopes: ReturnType<typeof createModuleScopes>
}>

/** Transform one normalized ES chunk while retaining its source locations. */
export function transformSystemJs(options: TransformSystemJsOptions): TransformSystemJsResult {
    const parseResult = parseSync(options.filename, options.code)
    if (parseResult.errors.length > 0) {
        const diagnostics = parseResult.errors.map((error) => error.message).join('; ')
        throw new Error(`Failed to parse ${options.filename} with Oxc: ${diagnostics}`)
    }

    const model = analyzeModule(parseResult.program, options.filename)
    const editor = new RolldownMagicString(options.code, { filename: options.filename })
    const bindings = createModuleBindings(editor, model)
    rewriteModule(editor, model, options, bindings)
    const shell = createRegistrationShell(model, options, bindings)
    assembleRegistration(editor, model.functions, shell, options.code.length)

    return {
        code: editor.toString(),
        map: options.sourcemap ? createSourceMap(editor, options.filename) : null
    }
}

/** Collects immutable compilation facts before any source range is changed. */
function analyzeModule(program: Program, filename: string): ModuleModel {
    // These journals are mutable only during this one linear analysis pass; all are exposed as readonly compilation facts.
    const identifierNames = new Set<string>()
    const exportNamesByLocal = new Map<string, string[]>()
    const dependencyBySource = new Map<string, MutableDependency>()
    const functions: OxcFunction[] = []
    const moduleVariables = new Map<VariableDeclaration, boolean>()
    // Repeated bare var declarations publish the same cell once at link time, in first declaration order.
    const bareVariables = new Set<string>()
    const importBindings = new Map<string, ImportBinding>()
    const outerBindings = new Set<string>()
    const lexicals = new Map<string, LexicalBinding>()
    const scopes = createModuleScopes()
    // Boundary depth excludes declarations and await expressions owned by nested functions or classes from module analysis.
    let moduleBoundaryDepth = 0
    let hasTopLevelAwait = false

    walk(program, {
        enter(node, parent) {
            scopes.collect(node, parent)
            if (node.type === 'Identifier') {
                identifierNames.add(node.name)
            }
            if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'eval') {
                // Evaluated source can refer to lexical cells outside the statically visible references.
                throw unsupported(filename, 'direct eval')
            }
            if (isModuleBoundary(node)) {
                moduleBoundaryDepth += 1
            }
            if (
                moduleBoundaryDepth === 0 &&
                (node.type === 'AwaitExpression' || (node.type === 'ForOfStatement' && node.await))
            ) {
                hasTopLevelAwait = true
            }
            if (
                node.type === 'VariableDeclaration' &&
                moduleBoundaryDepth === 0 &&
                (node.kind === 'var' || parent?.type === 'Program')
            ) {
                // The existing walk visits module cells in source order; retain that order instead of merging and sorting later.
                const iteration =
                    (parent?.type === 'ForInStatement' || parent?.type === 'ForOfStatement') && parent.left === node
                moduleVariables.set(node, iteration)
                requireSupportedVariableKind(node, filename)
                for (const declarator of node.declarations) {
                    visitBindingIdentifiers(declarator.id, ({ name }) => {
                        outerBindings.add(name)
                        if (node.kind !== 'var') {
                            lexicals.set(name, { end: declarator.end, immutable: node.kind === 'const' })
                        } else if (!declarator.init) {
                            bareVariables.add(name)
                        }
                    })
                }
            }
        },
        leave(node) {
            scopes.close(node)
            if (isModuleBoundary(node)) {
                moduleBoundaryDepth -= 1
            }
        }
    })

    // Final Rolldown chunks normally expose imports and exports as direct Program children. Declaration exports and
    // re-exports are intentionally not normalized here because accepting them would expand the semantic surface needlessly.
    for (const node of program.body) {
        switch (node.type) {
            case 'ImportDeclaration':
                collectImport(node, dependencyBySource, importBindings, outerBindings, filename)
                break
            case 'ExportNamedDeclaration':
                collectExports(node, exportNamesByLocal, filename)
                break
            case 'ExportDefaultDeclaration':
            case 'ExportAllDeclaration':
                throw unsupported(filename, `source-level ${node.type}`)
            case 'FunctionDeclaration': {
                // Anonymous and ambient functions cannot occur as direct declarations in final JavaScript chunks.
                const identifier = node.id as NonNullable<typeof node.id>
                functions.push(node)
                outerBindings.add(identifier.name)
                break
            }
            case 'ClassDeclaration': {
                // Within its definition a class name denotes a separate immutable binding.
                const identifier = node.id as NonNullable<typeof node.id>
                outerBindings.add(identifier.name)
                lexicals.set(identifier.name, { end: node.end, immutable: false })
                break
            }
        }
    }

    const generatedNames = createGeneratedNames(identifierNames)
    validateExportBindings(exportNamesByLocal, outerBindings, filename)

    return {
        bareVariables,
        dependencies: [...dependencyBySource.values()],
        exportNamesByLocal,
        functions,
        generatedNames,
        hasTopLevelAwait,
        importBindings,
        lexicals,
        moduleVariables,
        outerBindings,
        program,
        scopes
    }
}

/** Merges same-source imports because one SystemJS dependency has exactly one setter. */
function collectImport(
    declaration: ImportDeclaration,
    dependencyBySource: Map<string, MutableDependency>,
    importBindings: Map<string, ImportBinding>,
    outerBindings: Set<string>,
    filename: string
): void {
    if (declaration.phase || declaration.attributes.length > 0 || declaration.importKind === 'type') {
        throw unsupported(filename, 'import phases, attributes, or type-only imports')
    }

    const source = declaration.source.value
    // This map owns one mutable import list per source while declarations are folded; duplicate imports retain source order.
    const dependency = dependencyBySource.get(source) ?? { source, imports: [] }
    if (!dependencyBySource.has(source)) {
        dependencyBySource.set(source, dependency)
    }

    for (const specifier of declaration.specifiers) {
        const imported =
            specifier.type === 'ImportSpecifier'
                ? moduleExportName(specifier.imported)
                : specifier.type === 'ImportDefaultSpecifier'
                  ? 'default'
                  : null
        const binding = { imported, local: specifier.local.name, start: declaration.start }
        dependency.imports.push(binding)
        importBindings.set(binding.local, binding)
        outerBindings.add(binding.local)
    }
}

/** Records every public alias attached to one local binding. */
function collectExports(
    declaration: Extract<Program['body'][number], { type: 'ExportNamedDeclaration' }>,
    exportNamesByLocal: Map<string, string[]>,
    filename: string
): void {
    if (
        declaration.declaration ||
        declaration.source ||
        declaration.attributes.length > 0 ||
        declaration.exportKind === 'type'
    ) {
        throw unsupported(filename, 'declaration exports, re-exports, export attributes, or type-only exports')
    }

    for (const specifier of declaration.specifiers) {
        const local = moduleExportName(specifier.local)
        const exported = moduleExportName(specifier.exported)
        // Keep public names in source order when publishing all aliases of a cell.
        const names = exportNamesByLocal.get(local) ?? []
        names.push(exported)
        if (!exportNamesByLocal.has(local)) {
            exportNamesByLocal.set(local, names)
        }
    }
}

/** Rejects exports outside the direct normalized module cells supported by final Rolldown chunks. */
function validateExportBindings(
    exportNamesByLocal: ReadonlyMap<string, readonly string[]>,
    outerBindings: ReadonlySet<string>,
    filename: string
): void {
    for (const local of exportNamesByLocal.keys()) {
        if (!outerBindings.has(local)) {
            throw unsupported(filename, `export of non-module binding ${JSON.stringify(local)}`)
        }
    }
}

/** Visit only binding positions. Computed keys and default expressions are evaluated by JavaScript;
 * shorthand keys and anonymous initializers need their source names preserved when a target is redirected. */
function visitBindingIdentifiers(
    target: BindingTarget,
    visit: BindingVisitor,
    initializer?: Expression,
    shorthand?: boolean
): void {
    switch (target.type) {
        case 'Identifier':
            visit(target, shorthand === true, initializer)
            break
        case 'AssignmentPattern':
            visitBindingIdentifiers(
                target.left,
                visit,
                target.left.start === target.start ? target.right : undefined,
                shorthand
            )
            break
        case 'RestElement':
            visitBindingIdentifiers(target.argument, visit)
            break
        case 'ArrayPattern':
            for (const element of target.elements) {
                if (element) {
                    visitBindingIdentifiers(element, visit)
                }
            }
            break
        case 'ObjectPattern':
            for (const property of target.properties) {
                if (property.type === 'Property') {
                    visitBindingIdentifiers(property.value, visit, undefined, property.shorthand)
                } else {
                    visitBindingIdentifiers(property.argument, visit)
                }
            }
            break
    }
}

/** Index only the distinction the renderer needs: does a nested binding hide this module name?
 * Collect declarations before editing, then activate each scope's names once in the rewrite walk. */
function createModuleScopes() {
    // Collection-only stacks identify lexical declarations and the function/static-block owner of var declarations.
    const lexical: Node[] = []
    const variable: Node[] = []
    // A switch shares one case scope whose entry is *after* its discriminant, at the first case.
    const entries = new WeakMap<Node, Set<string>>()
    const exits = new WeakMap<Node, Set<string>>()
    function declare(owner: Node | undefined, name: string): void {
        if (!owner) {
            return
        }
        const existing = exits.get(owner)
        if (existing) {
            existing.add(name)
            return
        }
        const names = new Set([name])
        exits.set(owner, names)
        entries.set(owner.type === 'SwitchStatement' ? owner.cases[0]! : owner, names)
    }
    // The second walk only needs a nesting count per active name, not a lookup up the lexical scope chain.
    const hidden = new Map<string, number>()
    return {
        collect(node: Node, parent: Node | null): void {
            const enclosing = lexical[lexical.length - 1]
            switch (node.type) {
                case 'FunctionDeclaration':
                case 'FunctionExpression':
                case 'ArrowFunctionExpression':
                    if (node.type !== 'ArrowFunctionExpression' && node.id) {
                        declare(node.type === 'FunctionDeclaration' ? enclosing : node, node.id.name)
                    }
                    lexical.push(node)
                    for (const param of node.params) {
                        visitBindingIdentifiers(param, ({ name }) => declare(node, name))
                    }
                    break
                case 'ClassDeclaration':
                case 'ClassExpression':
                    if (node.id) {
                        if (node.type === 'ClassDeclaration') {
                            declare(enclosing, node.id.name)
                        }
                        declare(node, node.id.name)
                    }
                    lexical.push(node)
                    break
                case 'BlockStatement':
                    lexical.push(node)
                    // Function-body vars do not shadow module references in parameter initializers.
                    if (parent && isFunction(parent)) {
                        variable.push(node)
                    }
                    break
                case 'StaticBlock':
                    lexical.push(node)
                    variable.push(node)
                    break
                case 'CatchClause':
                    lexical.push(node)
                    if (node.param) {
                        visitBindingIdentifiers(node.param, ({ name }) => declare(node, name))
                    }
                    break
                case 'SwitchCase':
                    if (parent?.type === 'SwitchStatement' && parent.cases[0] === node) {
                        lexical.push(parent)
                    }
                    break
                case 'ForStatement':
                case 'ForOfStatement':
                case 'ForInStatement':
                    lexical.push(node)
                    break
                case 'VariableDeclaration': {
                    const owner = node.kind === 'var' ? variable[variable.length - 1] : enclosing
                    if (owner) {
                        for (const decl of node.declarations) {
                            visitBindingIdentifiers(decl.id, ({ name }) => declare(owner, name))
                        }
                    }
                    break
                }
            }
        },
        close(node: Node): void {
            if (lexical[lexical.length - 1] === node) {
                lexical.pop()
            }
            if (variable[variable.length - 1] === node) {
                variable.pop()
            }
        },
        enter(node: Node): void {
            const names = entries.get(node)
            if (names) {
                for (const name of names) {
                    hidden.set(name, (hidden.get(name) ?? 0) + 1)
                }
            }
        },
        leave(node: Node): void {
            const names = exits.get(node)
            if (names) {
                for (const name of names) {
                    const count = hidden.get(name)!
                    if (count === 1) {
                        hidden.delete(name)
                    } else {
                        hidden.set(name, count - 1)
                    }
                }
            }
        },
        isModule: (name: string) => !hidden.has(name)
    }
}

/** Module bindings outlive execute(). Keep initialization distinct from PutValue and use JS's own assignment operators. */
function createModuleBindings(editor: RolldownMagicString, model: ModuleModel) {
    const { exportBinding, exportTargets, initializers, read, immutable } = model.generatedNames
    // Per-transform journals intern one accessor per cell/use and reserve source identifiers already edited as targets.
    const writes = new Map<string, { getter: boolean; check: boolean; immutable: boolean }>()
    const inits = new Set<string>()
    const checked = new Set<string>()
    const targets = new WeakSet<Node>()
    // Close wrappers on AST exit: a declarator, an assignment and an anonymous arrow can share an end offset.
    const endings = new WeakMap<Node, string>()
    function preserveName(expression: Expression, local: string): void {
        if (isAnonymousDefinition(expression)) {
            // A computed property restores NamedEvaluation (including __proto__) without creating an inner binding.
            editor.prependRight(expression.start, `({[${JSON.stringify(local)}]:`)
            endings.set(expression, `}).${local}`)
        }
    }

    function publish(local: string, value: string): string {
        const names = model.exportNamesByLocal.get(local)
        if (!names) {
            return `${local}=${value}`
        }
        if (names.length === 1) {
            return `${exportBinding}(${JSON.stringify(names[0])},${local}=${value})`
        }
        // SystemJS enumerates this packet and notifies importers once, after all aliases are current.
        return `${local}=${value};${exportBinding}({__proto__:null,${names.map((name) => `[${JSON.stringify(name)}]:${value}`).join(',')}})`
    }

    function rewriteLeaf(
        id: BindingIdentifier,
        use: BindingUse,
        earliest: number,
        shorthand: boolean,
        initializer: Expression | undefined
    ): void {
        const local = id.name
        // Target identifiers (including unchanged declaration names) are never GetValue references.
        targets.add(id)
        const lexical = model.lexicals.get(local)
        const check = lexical !== undefined && earliest < lexical.end
        const constant = lexical?.immutable === true || model.importBindings.has(local)
        const exported = model.exportNamesByLocal.has(local)
        if (use === 'initialize') {
            if (!exported) {
                return
            }
            inits.add(local)
        } else {
            if ((!exported && !check && !constant) || !model.scopes.isModule(local)) {
                return
            }
            const entry = writes.get(local) ?? { getter: false, check: false, immutable: constant }
            entry.getter ||= use === 'read-write'
            entry.check ||= check
            writes.set(local, entry)
            if (check) {
                checked.add(local)
            }
        }
        const table = use === 'initialize' ? initializers : exportTargets
        editor.overwrite(id.start, id.end, `${shorthand ? `${local}:` : ''}${table}.${local}`)
        if (initializer) {
            preserveName(initializer, local)
        }
    }

    return {
        checked,
        rewriteTarget(target: BindingTarget, use: BindingUse, earliest: number, initializer?: Expression): void {
            visitBindingIdentifiers(
                target,
                (id, shorthand, init) => rewriteLeaf(id, use, earliest, shorthand, init),
                initializer
            )
        },
        initialization(node: Node, local: string, init: Expression | null): string {
            const names = model.exportNamesByLocal.get(local)
            const terminator = node.type === 'ClassDeclaration' ? ';' : ''
            if (names?.length === 1 && model.scopes.isModule(local)) {
                endings.set(node, `)${terminator}`)
                return `${exportBinding}(${JSON.stringify(names[0])},`
            }
            if (terminator) {
                endings.set(node, terminator)
            }
            if (!names || !model.scopes.isModule(local)) {
                return ''
            }
            inits.add(local)
            if (init) {
                preserveName(init, local)
            }
            return `${initializers}.`
        },
        rewriteRead(id: BindingIdentifier, parent: Node | null, earliest: number): void {
            const lexical = model.lexicals.get(id.name)
            if (
                !lexical ||
                earliest >= lexical.end ||
                targets.has(id) ||
                parent?.type === 'ExportSpecifier' ||
                // Exclude bound parameters in O(1) before reference classification can inspect their siblings.
                !model.scopes.isModule(id.name) ||
                !isReferenceIdentifier(id, parent)
            ) {
                return
            }
            checked.add(id.name)
            // Parentheses keep `new C()`, direct calls and tags as value references, never accessor-method calls.
            const key = parent?.type === 'Property' && parent.shorthand ? `${id.name}:` : ''
            editor.overwrite(id.start, id.end, `${key}(${read}(${id.name}))`)
        },
        finishExpression(node: Node): void {
            const suffix = endings.get(node)
            if (suffix) {
                editor.appendLeft(node.end, suffix)
            }
        },
        renderAccessors(): string {
            const writeProperties = [...writes].map(([local, entry]) => {
                const get = entry.getter ? `get ${local}(){return ${entry.check ? `${read}(${local})` : local}},` : ''
                const check = entry.check ? `${read}(${local});` : ''
                const set = entry.immutable ? `${immutable}()` : publish(local, exportTargets)
                return `${get}set ${local}(${exportTargets}){${check}${set}}`
            })
            const writeTable = writeProperties.length ? `var ${exportTargets}={${writeProperties.join(',')}};` : ''
            const initTable = inits.size
                ? `var ${initializers}={${[...inits].map((local) => `set ${local}(${initializers}){${publish(local, initializers)}}`).join(',')}};`
                : ''
            return writeTable + initTable
        },
        renderGuards(): string {
            // The private read function doubles as the sentinel: it cannot occur as an authored module value.
            const check = checked.size
                ? `function ${read}(v){if(v===${read})throw new ReferenceError("Cannot access binding before initialization");return v}`
                : ''
            const fail = [...writes.values()].some((entry) => entry.immutable)
                ? `function ${immutable}(){throw new TypeError("Assignment to constant binding")}`
                : ''
            return check + fail
        }
    }
}

function isAnonymousDefinition(expression: Expression): boolean {
    if (expression.type === 'ParenthesizedExpression') {
        return isAnonymousDefinition(expression.expression)
    }
    return (
        expression.type === 'ArrowFunctionExpression' ||
        ((expression.type === 'ClassExpression' || expression.type === 'FunctionExpression') && !expression.id)
    )
}

type ModuleBindings = ReturnType<typeof createModuleBindings>

/** Rewrite the module declaration in its enclosing scope, before entering any class-name scope. */
function rewriteModuleStatement(
    node: Node,
    editor: RolldownMagicString,
    bindings: ModuleBindings,
    model: ModuleModel
): void {
    switch (node.type) {
        case 'ImportDeclaration':
            editor.overwrite(node.start, node.end, '')
            break
        case 'ExportNamedDeclaration': {
            // Babel publishes each namespace alias at its export statement, in specifier order.
            const publications = node.specifiers.map((specifier) => {
                const local = moduleExportName(specifier.local)
                const binding = model.importBindings.get(local)
                return binding?.imported === null && binding.start < node.start
                    ? exportCallWith(model.generatedNames.exportBinding, moduleExportName(specifier.exported), local)
                    : ''
            })
            editor.overwrite(node.start, node.end, publications.join(''))
            break
        }
        case 'ClassDeclaration': {
            const local = node.id!.name
            const prefix = bindings.initialization(node, local, null)
            editor.prependRight(node.start, `;${prefix}${local}=`)
            break
        }
    }
}

/** Replace declaration syntax with initialization, keeping each declarator at its original evaluation point. */
function transformVariables(
    editor: RolldownMagicString,
    declaration: VariableDeclaration,
    iteration: boolean,
    bindings: ModuleBindings
): void {
    const first = declaration.declarations[0]!
    editor.overwrite(declaration.start, first.start, iteration ? '' : 'void (')
    for (const declarator of declaration.declarations) {
        const { id, init } = declarator
        if (iteration || id.type !== 'Identifier') {
            bindings.rewriteTarget(id, declaration.kind === 'var' ? 'write' : 'initialize', declaration.start)
            continue
        }
        if (!init && declaration.kind === 'var') {
            continue
        }
        // A bare lexical initializes to undefined here; a bare var does not write again.
        if (!init) {
            editor.appendLeft(id.end, '=void 0')
        }
        const prefix = bindings.initialization(declarator, id.name, init)
        if (prefix) {
            editor.prependRight(id.start, prefix)
        }
    }
}

/** A hoisted function may run during linking. Other top-level statements and the closures they create
 * cannot run before the preceding module declarations have executed. */
function rewriteModule(
    editor: RolldownMagicString,
    model: ModuleModel,
    options: TransformSystemJsOptions,
    bindings: ModuleBindings
): void {
    // Walk-local cursors track the earliest evaluation point and the lexical-this boundary.
    let earliest = 0
    let thisBoundaryDepth = 0
    walk(model.program, {
        enter(node, parent) {
            if (parent?.type === 'Program') {
                earliest = node.type === 'FunctionDeclaration' ? 0 : node.start
                rewriteModuleStatement(node, editor, bindings, model)
            }
            model.scopes.enter(node)
            if (isThisBoundary(node)) {
                thisBoundaryDepth += 1
            }
            switch (node.type) {
                case 'VariableDeclaration': {
                    const iteration = model.moduleVariables.get(node)
                    if (iteration !== undefined) {
                        transformVariables(editor, node, iteration, bindings)
                    }
                    break
                }
                case 'ImportExpression':
                    if (node.options || node.phase) {
                        throw unsupported(options.filename, 'dynamic import options or phases')
                    }
                    editor.overwrite(node.start, node.source.start, `${model.generatedNames.context}.import(`)
                    if (node.source.type === 'Literal' && typeof node.source.value === 'string') {
                        editor.overwrite(
                            node.source.start,
                            node.source.end,
                            JSON.stringify(options.resolveReference(node.source.value, 'dynamic'))
                        )
                    }
                    break
                case 'MetaProperty':
                    if (node.meta.name === 'import' && node.property.name === 'meta') {
                        editor.overwrite(node.start, node.end, `${model.generatedNames.context}.meta`)
                    }
                    break
                case 'ThisExpression':
                    if (thisBoundaryDepth === 0) {
                        editor.overwrite(node.start, node.end, 'void 0')
                    }
                    break
                case 'AssignmentExpression': {
                    const named =
                        node.left.start === node.start &&
                        (node.operator === '=' ||
                            node.operator === '&&=' ||
                            node.operator === '||=' ||
                            node.operator === '??=')
                    bindings.rewriteTarget(
                        node.left,
                        node.operator === '=' ? 'write' : 'read-write',
                        earliest,
                        named ? node.right : undefined
                    )
                    break
                }
                case 'UpdateExpression':
                    if (node.argument.type === 'Identifier') {
                        bindings.rewriteTarget(node.argument, 'read-write', earliest)
                    }
                    break
                case 'ForInStatement':
                case 'ForOfStatement':
                    if (node.left.type !== 'VariableDeclaration') {
                        bindings.rewriteTarget(node.left, 'write', earliest)
                    }
                    break
                case 'Identifier':
                    bindings.rewriteRead(node, parent, earliest)
                    break
            }
        },
        leave(node, parent) {
            model.scopes.leave(node)
            if (node.type === 'VariableDeclaration' && model.moduleVariables.get(node) === false) {
                const end = statementTerminatorStart(options.code, node.end)
                const needsTerminator = end === node.end && !(parent?.type === 'ForStatement' && parent.init === node)
                editor.appendLeft(end, needsTerminator ? ');' : ')')
            }
            bindings.finishExpression(node)
            if (isThisBoundary(node)) {
                thisBoundaryDepth -= 1
            }
        }
    })
}

type RegistrationShell = Readonly<{ prefix: string; suffix: string }>

/** Keep hoisted declarations in source order. Move the intervening execute-body ranges before the first function. */
function assembleRegistration(
    editor: RolldownMagicString,
    functions: readonly OxcFunction[],
    shell: RegistrationShell,
    end: number
): void {
    // Close execute on its own line, even when the final body segment ends with a line comment.
    const closeExecute = '\n}};'
    const first = functions[0]
    if (first) {
        // Each nonempty gap lies strictly after our fixed destination, including when the last function ends at EOF.
        for (const [index, declaration] of functions.entries()) {
            const gapEnd = functions[index + 1]?.start ?? end
            if (declaration.end < gapEnd) {
                editor.move(declaration.end, gapEnd, first.start)
            }
        }
        editor.prependRight(first.start, closeExecute)
    } else {
        editor.append(closeExecute)
    }
    editor.prepend(shell.prefix)
    editor.append(shell.suffix)
}

/** Creates the declaration and execution boundaries of the registration. */
function createRegistrationShell(
    model: ModuleModel,
    options: TransformSystemJsOptions,
    bindings: ModuleBindings
): RegistrationShell {
    const dependencies = model.dependencies.map((dependency) => options.resolveReference(dependency.source, 'static'))
    const setters = model.dependencies.map((dependency) => renderSetter(dependency, model))
    const functionNames = new Set(
        model.functions.map((declaration) => (declaration.id as NonNullable<typeof declaration.id>).name)
    )
    const earlyExports = renderEarlyExports(model, functionNames)
    // Functions declare their own registration-scope bindings; only the remaining cells need var declarations.
    const variables = [...model.outerBindings].filter((name) => !functionNames.has(name))
    const cells = variables.map((name) => (bindings.checked.has(name) ? `${name}=${model.generatedNames.read}` : name))
    const helpers = bindings.renderGuards() + renderForwardTracker(model)
    // Generated helpers use host builtins; authored cells (including Object and Error constructors) live in the block.
    const declarations = cells.length > 0 ? `${helpers ? 'let' : 'var'} ${cells.join(',')};` : ''
    const scopeStart = helpers ? `${helpers}{` : ''
    const scopeEnd = helpers ? '}' : ''
    const exportTargets = bindings.renderAccessors()
    const execute = model.hasTopLevelAwait ? 'async function' : 'function'
    // Imports, hoisted cells, and cyclically visible exports belong to declaration/link time. Original executable statements
    // remain inside execute(), which becomes async only when the module itself owns a top-level await.
    const declarationStart = `function(${model.generatedNames.exportBinding},${model.generatedNames.context}){"use strict";${scopeStart}${declarations}${exportTargets}${earlyExports}return {setters:[${setters.join(',')}],execute:${execute}(){`

    return options.format === 'system-register'
        ? {
              prefix: `System.register(${JSON.stringify(dependencies)},${declarationStart}`,
              suffix: `${scopeEnd}})`
          }
        : {
              prefix: `module.exports=[${JSON.stringify(dependencies)},${declarationStart}`,
              suffix: `${scopeEnd}}]`
          }
}

/** Publish hoisted declarations at link time; lexical initialization belongs to execute. */
function renderEarlyExports(model: ModuleModel, functionNames: ReadonlySet<string>): string {
    const entries: Array<Readonly<{ exported: string; value: string }>> = []

    for (const [local, exportedNames] of model.exportNamesByLocal) {
        if (!functionNames.has(local)) {
            continue
        }
        for (const exported of exportedNames) {
            entries.push({ exported, value: local })
        }
    }
    for (const local of model.bareVariables) {
        for (const exported of model.exportNamesByLocal.get(local) ?? []) {
            entries.push({ exported, value: 'void 0' })
        }
    }

    if (entries.length === 0) {
        return ''
    }
    if (entries.length === 1) {
        const [entry] = entries
        return exportCallWith(model.generatedNames.exportBinding, entry.exported, entry.value)
    }

    const properties = entries.map(({ exported, value }) => `[${JSON.stringify(exported)}]:${value}`).join(',')
    return `${model.generatedNames.exportBinding}({${properties}});`
}

/** A notification carries a full namespace, not a binding delta. Track the last publication per forwarded local,
 * using key presence for initialization and SameValue for subsequent writes. Commit before calling any importer. */
function renderForwardTracker(model: ModuleModel): string {
    const { publishedImports, updateImport } = model.generatedNames
    for (const local of model.exportNamesByLocal.keys()) {
        const binding = model.importBindings.get(local)
        if (binding && binding.imported !== null) {
            return `var ${publishedImports}={__proto__:null};function ${updateImport}(k,v){if(k in ${publishedImports}&&Object.is(${publishedImports}[k],v))return false;${publishedImports}[k]=v;return true}`
        }
    }
    return ''
}

/** Each setter consumes one dependency notification. Refresh all local cells before notifying downstream importers. */
function renderSetter(dependency: MutableDependency, model: ModuleModel): string {
    const { dependencyParameter: ns, exportBinding, forwardedExports, updateImport } = model.generatedNames
    const assignments = dependency.imports.map(
        ({ imported, local }) => `${local}=${imported === null ? ns : memberExpression(ns, imported)};`
    )
    const forwards = dependency.imports.flatMap(({ imported, local }) => {
        const aliases = model.exportNamesByLocal.get(local)
        return aliases && imported !== null ? [{ imported, local, aliases }] : []
    })
    // A named binding may still be absent on a partially initialized dependency.
    const changed = (imported: string, local: string): string =>
        `${JSON.stringify(imported)} in ${ns}&&${updateImport}(${JSON.stringify(local)},${local})`
    if (forwards.length === 1 && forwards[0].aliases.length === 1) {
        const { imported, local, aliases } = forwards[0]
        assignments.push(`if(${changed(imported, local)}){${exportCallWith(exportBinding, aliases[0], local)}}`)
    } else if (forwards.length > 0) {
        // Allocate a packet only for a nonempty delta. All its bindings are current before a reentrant notification.
        assignments.push(`var ${forwardedExports};`)
        for (const { imported, local, aliases } of forwards) {
            const properties = aliases.map((name) => `${memberExpression(forwardedExports, name)}=${local};`).join('')
            assignments.push(
                `if(${changed(imported, local)}){if(!${forwardedExports})${forwardedExports}={__proto__:null};${properties}}`
            )
        }
        assignments.push(`if(${forwardedExports})${exportBinding}(${forwardedExports});`)
    }
    return `function(${ns}){${assignments.join('')}}`
}

/** Publish one value under its public module export name. */
function exportCallWith(exportBinding: string, exported: string, value: string): string {
    return `${exportBinding}(${JSON.stringify(exported)},${value});`
}

/** Creates collision-free identifiers without requiring Babel's scope allocator. */
function createGeneratedNames(identifierNames: ReadonlySet<string>) {
    // The fixed helper-name families are disjoint, so only authored identifiers can collide with generated names.
    // Read the collected names directly: neither copying the set nor reserving generated names serves a later lookup.
    const take = (base: string): string => {
        // The suffix cursor advances only on an actual source collision and never escapes this allocation call.
        let suffix = 0
        let candidate = base
        while (identifierNames.has(candidate)) {
            suffix += 1
            candidate = `${base}${suffix}`
        }
        return candidate
    }

    return {
        context: take('__systemContext'),
        exportBinding: take('__systemExport'),
        exportTargets: take('__systemTargets'),
        initializers: take('__systemInit'),
        immutable: take('__systemImmutable'),
        read: take('__systemRead'),
        // Setters are sibling functions. One source-safe parameter name works for every dependency.
        dependencyParameter: take('__systemDependency'),
        forwardedExports: take('__systemForwarded'),
        publishedImports: take('__systemPublished'),
        updateImport: take('__systemUpdateImport')
    }
}

/** Normalizes identifier and quoted module names to the runtime property string. */
function moduleExportName(name: ModuleExportName): string {
    return name.type === 'Literal' ? String(name.value) : name.name
}

/** Uses dot access only when the imported name is a valid identifier. */
function memberExpression(object: string, property: string): string {
    return /^[$A-Z_a-z][$\w]*$/.test(property) ? `${object}.${property}` : `${object}[${JSON.stringify(property)}]`
}

function isFunction(node: Node): node is OxcFunction | Extract<Node, { type: 'ArrowFunctionExpression' }> {
    return (
        node.type === 'FunctionDeclaration' ||
        node.type === 'FunctionExpression' ||
        node.type === 'ArrowFunctionExpression' ||
        node.type === 'TSEmptyBodyFunctionExpression'
    )
}

function isModuleBoundary(node: Node): boolean {
    return isFunction(node) || node.type === 'ClassDeclaration' || node.type === 'ClassExpression'
}

function isThisBoundary(node: Node): boolean {
    return (
        (isFunction(node) && node.type !== 'ArrowFunctionExpression') ||
        node.type === 'ClassDeclaration' ||
        node.type === 'ClassExpression'
    )
}

function requireSupportedVariableKind(declaration: VariableDeclaration, filename: string): void {
    if (declaration.kind === 'using' || declaration.kind === 'await using' || declaration.declare) {
        throw unsupported(filename, 'using or ambient variable declaration')
    }
}

/** Places a closing edit before an optional semicolon owned by the declaration node. */
function statementTerminatorStart(code: string, end: number): number {
    return code[end - 1] === ';' ? end - 1 : end
}

/** Makes a future Rolldown grammar change fail closed with the affected chunk named. */
function unsupported(filename: string, construct: string): Error {
    return new Error(`Unsupported final Rolldown chunk ${filename}: ${construct}`)
}

/** Produces a Vite-compatible raw map that retains the complete pre-transform chunk as source content. */
function createSourceMap(editor: RolldownMagicString, filename: string): ExistingRawSourceMap {
    const generated = editor.generateMap({
        file: filename,
        hires: 'boundary',
        includeContent: true,
        source: filename
    })

    return {
        version: generated.version,
        file: generated.file,
        sources: generated.sources,
        sourcesContent: generated.sourcesContent,
        names: generated.names,
        mappings: generated.mappings
    }
}
