import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import type { RolldownOptions } from 'rolldown'
import type { InlineConfig, Plugin } from 'vite'
import { build, resolveConfig } from 'vite'
import { createMemoryTestProject } from '../../../tests/create-memory-test-project.ts'
import { createTestProject } from '../../../tests/create-test-project.ts'
import { saveWatchedSource } from '../../../tests/save-watched-source.ts'
import { createMiniWatchPlugin } from './create-mini-watch-plugin.ts'

const markerPattern = /^\/\/ [\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\n$/
const watchPlugin = () =>
    createMiniWatchPlugin({
        output: {
            projectConfigFilename: 'project.config.json',
            projectPrivateConfigFilename: 'project.private.config.json'
        }
    })

async function startWatch(context: TestContext, root: string, rolldownOptions: RolldownOptions) {
    const watcher = await build({
        root,
        configFile: false,
        logLevel: 'silent',
        plugins: [watchPlugin()],
        build: { watch: { watcher: { useDebounce: true } }, minify: false, rolldownOptions }
    })
    assert.ok(!Array.isArray(watcher) && 'on' in watcher)
    context.after(() => watcher.close())

    // Tests consume one result before saving the next edit. Keep failures until the assertion awaits them.
    let result = Promise.withResolvers<Error | undefined>()
    watcher.on('event', (event) => {
        if (event.code === 'ERROR') {
            result.resolve(event.error)
        } else if (event.code === 'BUNDLE_END') {
            result.resolve(undefined)
        }
    })
    return {
        close: () => watcher.close(),
        async nextBuild() {
            const error = await result.promise
            result = Promise.withResolvers<Error | undefined>()
            if (error) {
                throw error
            }
        }
    }
}

test('enables the filesystem policy only for physical watch builds, including production mode', async (context) => {
    const root = createMemoryTestProject(context)
    const options = {
        root,
        configFile: false,
        mode: 'production',
        plugins: [watchPlugin()]
    } satisfies InlineConfig
    const watched = await resolveConfig({ ...options, build: { watch: {}, emptyOutDir: true } }, 'build')
    assert.equal(watched.build.emptyOutDir, false)
    assert.ok(watched.plugins.some(({ name }) => name === 'vpt:mini-watch'))
    const excluded = [
        { command: 'serve', build: { watch: {} } },
        { command: 'build', build: {} },
        { command: 'build', build: { watch: {}, write: false } },
        { command: 'build', build: { watch: { skipWrite: true } } }
    ] as const
    for (const { command, build } of excluded) {
        const config = await resolveConfig({ ...options, build: { ...build, emptyOutDir: true } }, command)
        assert.equal(config.build.emptyOutDir, true)
        assert.ok(!config.plugins.some(({ name }) => name === 'vpt:mini-watch'))
    }
})

test('preserves XHS shared and private project configuration during startup cleanup', async (context) => {
    const root = createMemoryTestProject(context)
    const outDir = path.join(root, 'dist')
    await fs.mkdir(outDir)
    const projectConfig = path.join(outDir, 'project.config.json')
    const privateConfig = path.join(outDir, 'project.private.config.json')
    const obsoleteFile = path.join(outDir, 'old.js')
    await fs.writeFile(projectConfig, '{"appid":"xhs-fixture"}')
    await fs.writeFile(privateConfig, '{"setting":{"urlCheck":false}}')
    await fs.writeFile(obsoleteFile, 'obsolete')
    await resolveConfig({ root, configFile: false, plugins: [watchPlugin()], build: { watch: {}, outDir } }, 'build')
    assert.equal(await fs.readFile(projectConfig, 'utf8'), '{"appid":"xhs-fixture"}')
    assert.equal(await fs.readFile(privateConfig, 'utf8'), '{"setting":{"urlCheck":false}}')
    await assert.rejects(fs.access(obsoleteFile), { code: 'ENOENT' })
})

test('a missing entry leaves the reload marker absent when the watcher closes', async (context) => {
    const root = await createTestProject('watch-error-')
    const watcher = await startWatch(context, root, { input: path.join(root, 'missing.js') })
    await assert.rejects(watcher.nextBuild(), /missing\.js/)
    await watcher.close()
    await assert.rejects(fs.access(path.join(root, 'dist/hmr/watch.js')), { code: 'ENOENT' })
})

test('the reload marker accompanies the written bundle even if a later output hook fails', async (context) => {
    const root = await createTestProject('watch-late-')
    const input = path.join(root, 'app.js')
    const dir = path.join(root, 'client')
    await fs.writeFile(input, 'console.log(1)\n')
    const lateWriter: Plugin = {
        name: 'test:late-writer',
        writeBundle: {
            order: 'post',
            handler() {
                throw new Error('late writer failed')
            }
        }
    }
    const watcher = await startWatch(context, root, { input, output: { dir, plugins: [lateWriter] } })
    await assert.rejects(watcher.nextBuild(), /late writer failed/)
    assert.match(await fs.readFile(path.join(dir, 'hmr/watch.js'), 'utf8'), markerPattern)
})

test('watch cleans at startup, preserves live output and signals reloads after ordinary writes', {
    timeout: 30_000
}, async (context) => {
    const root = await createTestProject('mini-watch-')
    const outDir = path.join(root, 'dist')
    const appFile = path.join(outDir, 'app.js')
    const markerFile = path.join(outDir, 'hmr/watch.js')
    const sourceFile = path.join(root, 'app.js')
    const lazyFile = path.join(root, 'lazy.js')
    const renderApp = (module: 'lazy' | 'more') =>
        `export const load = () => import('./lazy.js');\nexport const more = () => import('./${module}.js');\n`
    const appSource = renderApp('lazy')
    await fs.writeFile(sourceFile, appSource)
    await fs.writeFile(lazyFile, 'export const value = 1;\n')
    await fs.mkdir(path.join(outDir, 'obsolete/nested'), { recursive: true })
    await fs.writeFile(path.join(outDir, 'obsolete/nested/old.js'), 'obsolete')
    const directoryInode = (await fs.stat(path.join(outDir, 'obsolete/nested'))).ino
    // Compare the in-progress output with the previous successful build and control one failed write.
    let rejectWrite = false
    let writtenApp = ''
    let publishedMarker: string | undefined
    const fixture: Plugin = {
        name: 'test:watch-output',
        generateBundle() {
            this.emitFile({ type: 'asset', fileName: 'app.json', source: '{"pages":[]}' })
            this.emitFile({ type: 'asset', fileName: 'native/component.wxml', source: '<view />' })
        },
        async writeBundle(_options, bundle) {
            assert.equal(bundle['app.js'].type, 'chunk', 'App must remain in ordinary Rolldown output')
            writtenApp = await fs.readFile(appFile, 'utf8')
            if (publishedMarker === undefined) {
                await assert.rejects(fs.access(markerFile), { code: 'ENOENT' })
            } else {
                assert.equal(await fs.readFile(markerFile, 'utf8'), publishedMarker)
            }
            assert.equal(await fs.readFile(path.join(outDir, 'native/component.wxml'), 'utf8'), '<view />')
            if (rejectWrite) {
                throw new Error('test: write rejected')
            }
        }
    }
    const start = () =>
        startWatch(context, root, {
            input: { app: sourceFile },
            preserveEntrySignatures: 'allow-extension',
            output: { entryFileNames: '[name].js', chunkFileNames: 'assets/[name].js', plugins: [fixture] }
        })
    // The restart reuses the same files and assertions with a fresh watcher.
    let watcher = await start()
    const expectCompleted = async () => {
        await watcher.nextBuild()
        const marker = await fs.readFile(markerFile, 'utf8')
        assert.match(marker, markerPattern)
        assert.notEqual(marker, publishedMarker)
        publishedMarker = marker
        assert.equal(await fs.readFile(appFile, 'utf8'), writtenApp, 'The reload cue must leave App intact')
        return marker
    }
    const initialMarker = await expectCompleted()
    const initialChunk = (await fs.readdir(path.join(outDir, 'assets')))[0]
    assert.equal(initialChunk, 'lazy.js')
    await assert.rejects(fs.access(path.join(outDir, 'obsolete/nested/old.js')), { code: 'ENOENT' })

    await saveWatchedSource(lazyFile, 'export const value = 2;\n')
    assert.notEqual(await expectCompleted(), initialMarker)
    assert.match(await fs.readFile(path.join(outDir, 'assets', initialChunk), 'utf8'), /value = 2;/)
    assert.equal((await fs.stat(path.join(outDir, 'obsolete/nested'))).ino, directoryInode)

    await fs.writeFile(path.join(root, 'more.js'), 'export const more = true;\n')
    await saveWatchedSource(sourceFile, renderApp('more'))
    await expectCompleted()
    const extraChunk = path.join(outDir, 'assets/more.js')
    await fs.access(extraChunk)
    await saveWatchedSource(sourceFile, appSource)
    const lastGoodMarker = await expectCompleted()
    await fs.access(extraChunk)
    const lastGoodApp = await fs.readFile(appFile, 'utf8')

    await saveWatchedSource(lazyFile, 'export const value = };\n')
    await assert.rejects(watcher.nextBuild())
    assert.equal(await fs.readFile(markerFile, 'utf8'), lastGoodMarker)
    assert.equal(await fs.readFile(appFile, 'utf8'), lastGoodApp)

    rejectWrite = true
    await saveWatchedSource(lazyFile, 'export const value = 3;\n')
    await assert.rejects(watcher.nextBuild(), /test: write rejected/)
    assert.equal(await fs.readFile(markerFile, 'utf8'), lastGoodMarker)

    rejectWrite = false
    await saveWatchedSource(lazyFile, 'export const value = 4;\n')
    const recoveredMarker = await expectCompleted()
    await watcher.close()
    assert.equal(await fs.readFile(markerFile, 'utf8'), recoveredMarker)
    publishedMarker = undefined
    watcher = await start()
    assert.notEqual(await expectCompleted(), recoveredMarker, 'No-edit restarts need fresh bytes')
    await assert.rejects(fs.access(extraChunk), { code: 'ENOENT' })
    assert.equal((await fs.stat(path.join(outDir, 'obsolete/nested'))).ino, directoryInode)
    assert.equal(await fs.readFile(sourceFile, 'utf8'), appSource)
})
