import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Selection } from '../panel/selection.js'

const f = (id, parentId = null) => ({ f: { id, parentId } })
const ROWS = [{ all: true }, f(1), f(2, 1), f(3)]

test('a click chooses one folder, a second on it keeps it, All leaves every folder', () => {
  const s = new Selection()
  s.only(ROWS[1])
  s.only(ROWS[3])
  s.only(ROWS[3])
  assert.deepEqual(s.folders, [3])
  s.only(ROWS[0])
  assert.deepEqual(s.folders, [])
})

test('Ctrl adds folders and takes them away', () => {
  const s = new Selection()
  s.only(ROWS[1])
  s.toggle(3)
  assert.deepEqual(s.folders, [1, 3])
  s.toggle(1)
  assert.deepEqual(s.folders, [3])
  s.only(ROWS[2])
  assert.deepEqual(s.folders, [2], 'a plain click ends it')
})

test('a held finger starts several, and the last one taken away ends them', () => {
  const s = new Selection()
  s.set([1])
  s.hold(3)
  assert.deepEqual(s.folders, [1, 3])
  assert.equal(s.held, true)
  s.toggle(1)
  s.toggle(3)
  assert.deepEqual([s.folders, s.held, s.many], [[], false, false])
})

test('the filter chooses its first folder, and a cleared one gives back what was chosen', () => {
  const s = new Selection()
  s.set([3])
  s.typed()
  s.settle([{ create: 'b' }, f(1), f(2, 1)], 'b')
  assert.deepEqual(s.folders, [1], 'the row that makes a folder is passed over')
  s.settle([{ create: 'b' }, f(2, 1), f(1)], 'b')
  assert.deepEqual(s.folders, [2], 'a list that arrives later counts')
  s.typed()
  s.settle(ROWS, '')
  assert.deepEqual(s.folders, [3])
  s.settle([{ create: 'new' }], 'new')
  assert.equal(s.cursor.create, 'new', 'alone it is the one')
  assert.deepEqual(s.folders, [3], 'and no folder yet')
  s.typed()
  s.settle([], 'zzz')
  assert.equal(s.cursor, null)
})

test('a click holds against the filter until its text changes', () => {
  const s = new Selection()
  s.settle([f(1), f(2, 1)], 'a')
  s.only(f(2, 1))
  s.settle([f(1), f(2, 1)], 'a')
  assert.deepEqual(s.folders, [2])
  s.typed()
  s.settle([f(1)], 'ab')
  assert.deepEqual(s.folders, [1])
})

test('folders chosen with Ctrl from two filters stay together', () => {
  const s = new Selection()
  s.settle([f(1)], 'a')
  s.toggle(1)
  assert.deepEqual(s.folders, [1], 'the filter\'s own choice is kept')
  s.typed()
  s.settle([f(3)], 'b')
  assert.deepEqual(s.folders, [1, 3])
})

test('the arrows go from what is chosen and stop at the ends', () => {
  const s = new Selection()
  s.step(ROWS, 1)
  assert.deepEqual(s.folders, [1], 'from All')
  for (let i = 0; i < 9; i++) s.step(ROWS, 1)
  assert.deepEqual(s.folders, [3])
  for (let i = 0; i < 9; i++) s.step(ROWS, -1)
  assert.deepEqual(s.folders, [])
  s.set([1])
  s.step(ROWS, 1)
  s.settle([{ all: true }, f(1), f(3)], '')
  assert.deepEqual(s.folders, [2], 'chosen also when its row is folded away')
})
