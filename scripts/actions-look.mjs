#!/usr/bin/env node
// What the AI looks at to cut a long take into actions and say what each is
// (Émile's docs/emile/TECH.md §12.1 动作): for each take of the action packs
// named (CMU's when none), its frames, one about every second, ten to a row
// with the time on each (<take>-<page>.jpg, forty frames a page), and the
// numbers frames do not show (<take>.txt: how far from where it began,
// which way it faces, which way and how fast it goes against the way it
// faces, how high the hips are, both feet off the ground, a hand above the
// head), in .actions-work/look/<pack>/. A take already looked at is kept.
//
//   node scripts/actions-look.mjs [--code2film ../Emile/code2film] [--jobs 3] [pack…]
//   node scripts/actions-look.mjs --loops     (each cut in scripts/actions.json: does its end run on into its start)
//
// The figure and the drawing are code2film's (the scene scripts/actions-look.html).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const ROOT = path.resolve(import.meta.dirname, '..')
const ACTIONS = path.join(ROOT, 'emile', 'actions')
const OUT = path.join(ROOT, '.actions-work', 'look')
const SPEC = path.join(ROOT, 'scripts', 'actions.json')
const args = process.argv.slice(2)
const option = (name, or) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args.splice(i, 2)[1] : or }
const code2film = path.resolve(option('code2film', path.join(ROOT, '..', 'Emile', 'code2film')))
const jobs = Number(option('jobs', 3))
const loops = args.includes('--loops')
const named = args.filter(a => !a.startsWith('--'))
const { serve } = await import(pathToFileURL(path.join(code2film, 'src', 'cli', 'serve.mjs')).href)
const { openScene, findFfmpeg } = await import(pathToFileURL(path.join(code2film, 'src', 'cli', 'browser.mjs')).href)
const ffmpeg = findFfmpeg()

// The scene, beside the packs it reads (code2film serves only what is beside a scene)
const page = path.join(ROOT, '.actions-work', 'look-page')
fs.mkdirSync(page, { recursive: true })
fs.copyFileSync(path.join(ROOT, 'scripts', 'actions-look.html'), path.join(page, 'scene.html'))
if (!fs.existsSync(path.join(page, 'actions'))) fs.symlinkSync(ACTIONS, path.join(page, 'actions'))

const PER_ROW = 10, PER_PAGE = 40
const packOf = name => JSON.parse(fs.readFileSync(path.join(ACTIONS, name, 'pack.json'), 'utf8'))
// About a frame a second: at least six, at most 120
const timesOf = seconds => {
  const n = Math.min(120, Math.max(6, Math.ceil(seconds)))
  return Array.from({ length: n }, (_, i) => Math.round(((seconds * (i + 0.5)) / n) * 10) / 10)
}

function work() {
  if (loops) {
    const spec = JSON.parse(fs.readFileSync(SPEC, 'utf8'))
    const list = []
    for (const [trial, cuts] of Object.entries(spec.cmu.cuts ?? {})) {
      const subject = Number(trial.split('_')[0]), pack = `cmu-${String(subject).padStart(2, '0')}`
      cuts.forEach(c => list.push({ pack, url: `./actions/${pack}/motion/${trial.toLowerCase()}.bvh`, cut: c }))
    }
    return { list, spec }
  }
  const packs = named.length ? named : fs.readdirSync(ACTIONS).filter(n => n.startsWith('cmu-')).sort()
  // What the database calls each take (its index): a word or two, often not what it is
  const { cmu } = JSON.parse(fs.readFileSync(SPEC, 'utf8'))
  const said = {}
  for (const line of fs.readFileSync(path.join(ROOT, cmu.from, 'cmu-mocap-index-text.txt'), 'utf8').split(/\r?\n/)) {
    const t = /^(\d+_\d+)\t(.+)$/.exec(line)
    if (t) said[t[1]] = t[2].trim()
  }
  const list = []
  for (const name of packs) {
    const pack = packOf(name)
    if (!name.startsWith('cmu-')) throw new Error(`${name}: only CMU takes are cut (a glTF animation, a 100STYLE take is one action already)`)
    // A take once, however many actions it was cut into
    for (const c of pack.action.clips.filter((c, i, all) => all.findIndex(o => o.file === c.file) === i)) {
      if (fs.existsSync(path.join(OUT, name, `${c.name}.txt`))) continue
      list.push({ pack: name, url: `./actions/${name}/motion/${c.file}`, clip: c, title: pack.title.en, said: said[c.name] ?? '' })
    }
  }
  return { list }
}

const { list, spec } = work()
console.log(`${list.length} ${loops ? 'cuts to measure' : 'takes to look at'}, ${jobs} at a time`)
const server = await serve(path.join(page, 'scene.html'))
let done = 0
const t0 = Date.now()

async function one(scene, item) {
  if (loops) {
    const got = await scene.evaluate(`take(${JSON.stringify({ url: item.url, from: item.cut.from, to: item.cut.to, times: [] })})`)
    item.cut.loop = got.loop
    return
  }
  const { clip } = item
  // The whole take, whatever part of it an action is
  const head = fs.readFileSync(path.join(ACTIONS, item.pack, 'motion', clip.file), 'utf8')
  const times = timesOf(Number(/^Frames:\s*(\d+)/m.exec(head)[1]) * Number(/^Frame Time:\s*([\d.]+)/m.exec(head)[1]))
  const got = await scene.evaluate(`take(${JSON.stringify({ url: item.url, times })})`)
  const errors = await scene.errors()
  if (errors.length) throw new Error(`${item.pack} ${clip.name}: ${errors.join('; ')}`)
  const dir = path.join(OUT, item.pack)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'look-'))
  fs.mkdirSync(dir, { recursive: true })
  for (const [i, t] of times.entries()) fs.writeFileSync(path.join(tmp, `${String(i).padStart(3, '0')}.png`), await scene.frame(Math.round(t * 10)))
  const rows = Math.ceil(Math.min(times.length, PER_PAGE) / PER_ROW)
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-i', path.join(tmp, '%03d.png'), '-vf', `tile=${PER_ROW}x${rows}:padding=2:color=white`, '-q:v', '4', path.join(dir, `${clip.name}-%d.jpg`)])
  fs.rmSync(tmp, { recursive: true, force: true })
  const pages = Math.ceil(times.length / PER_PAGE)
  const lines = [
    `${item.pack} · ${item.title}`,
    `take ${clip.name} (motion/${clip.file}), ${got.seconds.toFixed(1)} s; the database calls it: "${item.said}"`,
    `whole take: the hips went ${got.path} m in all and ended ${got.net} m from where they began; the body turned ${got.turned}° in all`,
    `frames: ${times.length}, ten a row, the time on each, in ${Array.from({ length: pages }, (_, i) => `${clip.name}-${i + 1}.jpg`).join(', ')}`,
    `hips: % of their height standing (100 standing, about 60 sitting on a chair, under 30 lying)`,
    '',
    't (s)\tfrom start (m)\tfacing (° from its start)\tmoving\thips %\tfeet\thands',
    ...got.rows.map(r => [r.t, r.from_start, r.facing, r.moving, r.hips, r.feet, r.hands].join('\t'))
  ]
  fs.writeFileSync(path.join(dir, `${clip.name}.txt`), `${lines.join('\n')}\n`)
}

const queue = [...list]
await Promise.all(Array.from({ length: Math.min(jobs, list.length) }, async () => {
  const scene = await openScene(server.url)
  try {
    while (queue.length) {
      const item = queue.shift()
      await one(scene, item)
      if (++done % 25 === 0 || done === list.length) console.log(`${done} of ${list.length}, ${((Date.now() - t0) / 1000).toFixed(0)} s`)
    }
  } finally { scene.close() }
}))
server.close()
if (loops) {
  fs.writeFileSync(SPEC, `${JSON.stringify(spec, null, 1)}\n`)
  console.log(`${list.filter(i => i.cut.loop).length} of ${list.length} cuts loop; scripts/actions.json written`)
}
