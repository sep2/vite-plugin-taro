import assert from 'node:assert/strict'
import { readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { createTestProject } from './create-test-project.ts'
import { publishSourceGeneration } from './publish-source-generation.ts'

test('successive source generations update the same watched file', async () => {
    const file = path.join(await createTestProject('watched-source-'), 'page.ts')
    await writeFile(file, '')
    const { ino } = await stat(file)
    for (const [source, expected] of [
        ['// 一二', '// 一二'],
        ['// 三', '// 三   '],
        ['', ''],
        ['// recovered', '// recovered']
    ]) {
        await publishSourceGeneration(file, source)
        assert.equal((await stat(file)).ino, ino)
        assert.equal(await readFile(file, 'utf8'), expected)
    }
})
