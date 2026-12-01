#!/usr/bin/env node
// Makes the action packs (emile/actions/<name>/; Émile's docs/emile/TECH.md
// §12.1 动作) from the libraries as downloaded into .actions-work/ (not
// committed; .actions-work/SOURCES.md says where each came from and under
// what licence):
//
//   glTF sets (KayKit, Quaternius): one pack a .glb, its file copied into
//   motion/ as it is, each animation a clip; what each clip is comes from
//   scripts/actions.json (words), clips named in its skip list (T-poses,
//   still poses, a rig's own shapeshift) left out
//   BVH sets (CMU, 100STYLE): one pack a group of files, kept at 30 frames
//   a second without the T-pose a recording opens on; a 100STYLE file is a
//   clip, a CMU take is cut into actions by the AI looking at it
//   (scripts/actions-look.mjs; the cuts, with their words and whether they
//   loop, in scripts/actions.json cmu.cuts: a take with none is left out).
//   While cmu.held is true (its terms of use not yet confirmed) the CMU packs
//   are made in .actions-work/held/emile/actions/, not published
//
//   node scripts/actions.mjs [name…]        (all when none named)
//
// motion/ is not committed: build.mjs publishes it as the version's asset
// (assets/<publisher>-<name>-<version>-motion.zip).

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const OUT = path.join(ROOT, 'emile', 'actions')
// Packs whose source's terms are not yet confirmed (actions.json: held) are made here, outside
// what build.mjs publishes and outside git: usable on this machine (code2film --packs), not given out
const HELD = path.join(ROOT, '.actions-work', 'held', 'emile', 'actions')
const VERSION = '1.0.0'
const spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'actions.json'), 'utf8'))
const only = process.argv.slice(2)
const wanted = name => !only.length || only.includes(name)
const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
const round = v => Math.round(v * 1000) / 1000
// A slug of at most 40 letters, cut where a word ends
const short = s => (s.length <= 40 ? s : s.slice(0, 41).replace(/-[^-]*$/, ''))

// A .glb's JSON chunk
function gltfOf(file) {
  const b = fs.readFileSync(file)
  if (b.readUInt32LE(0) !== 0x46546c67) throw new Error(`${file} is not a .glb`)
  return JSON.parse(b.subarray(20, 20 + b.readUInt32LE(12)).toString('utf8'))
}

function write(name, pack, motion, out = OUT) {
  const dir = path.join(out, name)
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(path.join(dir, 'motion'), { recursive: true })
  // each file: a path to copy, or its content
  for (const [to, from] of motion) {
    if (typeof from === 'string') fs.copyFileSync(from, path.join(dir, 'motion', to))
    else fs.writeFileSync(path.join(dir, 'motion', to), from)
  }
  fs.writeFileSync(path.join(dir, 'pack.json'), `${JSON.stringify(pack, null, 2)}\n`)
  return pack.action.clips.length
}

const pack = (name, set, action) => ({
  id: `emile/${name}`, kind: 'action', version: VERSION, title: set.title, description: set.description,
  params: [], action, sources: set.sources, licence: set.sources[0].licence, publisher: 'emile'
})

// ------------------------------------------------------------------ glTF sets

let made = 0, clips = 0
for (const set of spec.gltf) {
  if (!wanted(set.name)) continue
  const from = path.join(ROOT, set.from)
  const gltf = gltfOf(from)
  const file = `${set.name}.glb`
  const unknown = []
  const list = gltf.animations.filter(a => !spec.skip.includes(a.name)).map(a => {
    const words = spec.words[a.name]
    if (!words) unknown.push(a.name)
    const seconds = Math.max(...a.channels.map(c => gltf.accessors[a.samplers[c.sampler].input].max?.[0] ?? 0))
    return { id: slug(a.name), name: a.name, seconds: round(seconds), loop: words?.loop ?? false, words: { en: words?.en ?? '', 'zh-CN': words?.['zh-CN'] ?? '' } }
  })
  if (unknown.length) throw new Error(`${set.name}: no words for ${unknown.join(', ')} (scripts/actions.json words)`)
  clips += write(set.name, pack(set.name, set, { format: 'gltf', skeleton: set.skeleton, file, clips: list }), [[file, from]])
  made++
}

// ------------------------------------------------------------------ BVH sets

// A BVH at 30 frames a second, without the T-pose its recording opens on
// (CMU's and 100STYLE's first frame), or null when it is too short
// from, to: the frames kept (the source's own numbering); upTo: seconds kept at most
function resampled(text, { dropFirst = false, from = 0, to = Infinity, upTo = Infinity } = {}) {
  const lines = text.split(/\r?\n/)
  const m = lines.findIndex(l => /^MOTION/.test(l))
  const time = Number(lines[m + 2].split(':')[1])
  let frames = lines.slice(m + 3).filter(l => l.trim())
  if (dropFirst) frames = frames.slice(1)
  frames = frames.slice(from, Math.min(to, from + Math.round(upTo / time)))
  const step = Math.max(1, Math.round(1 / 30 / time))
  let kept = frames.filter((_, i) => i % step === 0).map(l => l.trim().split(/\s+/).join(' '))
  // Some takes open on more than one frame of the T-pose, stood elsewhere: the root leaps from
  // it to where the take begins (more than 10 units, a third of a metre, in a frame). The take
  // starts after the leap; left in, the T-pose sets the floor and the whole take floats
  if (dropFirst) {
    const root = l => l.split(' ').slice(0, 3).map(Number)
    const leap = kept.slice(1, 60).findLastIndex((l, i) => { const a = root(kept[i]), b = root(l); return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) > 10 })
    if (leap >= 0) kept = kept.slice(leap + 1)
  }
  if (kept.length < 3) return null
  const head = lines.slice(0, m + 1).map(l => l.replace(/\s+$/, ''))
  return { text: `${[...head, `Frames: ${kept.length}`, `Frame Time: ${(time * step).toFixed(7)}`, ...kept].join('\n')}\n`, seconds: round(kept.length * time * step) }
}

// CMU: one pack a subject (named by the database's index), its takes cut into actions
if (spec.cmu) {
  const base = path.join(ROOT, spec.cmu.from)
  const index = fs.readFileSync(path.join(base, 'cmu-mocap-index-text.txt'), 'utf8')
  const titles = {}
  for (const line of index.split(/\r?\n/)) {
    const s = /^Subject #(\d+) \((.*)\)\s*$/.exec(line)
    if (s) titles[Number(s[1])] = s[2].replace(/\s*\(2 subjects.*$|\s*\(pantomime.*$/, '').trim()
  }
  // A take the database holds twice, under another subject's number (all of 91 again as 105,
  // 85 as 117 …), is made once: under the lower number
  const taken = new Set(), made_ = new Set()
  const cmuOut = spec.cmu.held ? HELD : OUT
  for (const folder of fs.readdirSync(path.join(base, 'data')).sort((a, b) => Number(a) - Number(b))) {
    const n = Number(folder), name = `cmu-${String(n).padStart(2, '0')}`
    const wantedHere = wanted(name) || wanted('cmu')
    const motion = [], list = []
    for (const f of fs.readdirSync(path.join(base, 'data', folder)).filter(f => f.endsWith('.bvh')).sort()) {
      const trial = f.replace(/\.bvh$/, '')
      const got = resampled(fs.readFileSync(path.join(base, 'data', folder, f), 'utf8'), { dropFirst: true })
      if (!got) continue
      const digest = crypto.createHash('sha256').update(got.text).digest('hex')
      if (taken.has(digest)) continue
      taken.add(digest)
      if (!wantedHere) continue
      const cuts = spec.cmu.cuts[trial]
      if (!cuts) throw new Error(`${trial} has not been cut (scripts/actions.json cmu.cuts; scripts/actions-look.mjs shows it)`)
      if (!cuts.length) continue
      const file = `${trial.toLowerCase()}.bvh`
      motion.push([file, Buffer.from(got.text)])
      // Each cut an action: a part of the take, its words the AI's from looking at it
      for (const c of cuts) {
        if (c.to > got.seconds + 0.05) throw new Error(`${trial}: a cut ends at ${c.to} s, after the take (${got.seconds} s)`)
        const base = `${short(slug(c.en))}-${trial.split('_')[1]}`
        let id = base
        for (let k = 2; list.some(l => l.id === id); k++) id = `${base}-${k}`
        list.push({ id, name: trial, file, from: c.from, to: c.to, seconds: round(c.to - c.from), loop: c.loop, words: { en: c.en, 'zh-CN': c['zh-CN'] } })
      }
    }
    if (!list.length) continue
    const title = titles[n] ?? `subject ${n}`
    const set = {
      title: { en: `CMU · ${n}: ${title}`, 'zh-CN': `CMU · ${n}：${spec.cmu.subjects[n] ?? title}` },
      description: { en: `Motion capture of one person: ${title}`, 'zh-CN': `一个人的动作捕捉：${spec.cmu.subjects[n] ?? title}` },
      sources: spec.cmu.sources
    }
    clips += write(name, pack(name, set, { format: 'bvh', skeleton: 'cmu', clips: list }), motion, cmuOut)
    made_.add(name)
    made++
  }
  // A subject left with nothing of its own (all copies, or nothing kept) has no pack
  if (!only.length || wanted('cmu')) {
    for (const at of [OUT, HELD].filter(d => fs.existsSync(d))) {
      for (const old of fs.readdirSync(at).filter(d => d.startsWith('cmu-') && !(made_.has(d) && at === cmuOut))) fs.rmSync(path.join(at, old), { recursive: true, force: true })
    }
  }
}

// 100STYLE: one pack a style, each kind of moving a clip: the first seconds
// of its take, inside the frames the dataset marks as clean (Frame_Cuts.csv)
if (spec.style100) {
  const s100 = spec.style100, base = path.join(ROOT, s100.from)
  const csv = f => fs.readFileSync(path.join(base, f), 'utf8').trim().split(/\r?\n/).map(l => l.split(','))
  const [head, ...cuts] = csv('Frame_Cuts.csv')
  const said = Object.fromEntries(csv('Dataset_List.csv').slice(1).map(r => [r[0], r[1].trim()]))
  for (const row of cuts) {
    const style = row[0], name = `100style-${slug(style)}`
    if (!wanted(name) && !wanted('100style')) continue
    const motion = [], list = []
    for (const [kind, [id, en, zhKind, loop]] of Object.entries(s100.kinds)) {
      const start = Number(row[head.indexOf(`${kind}_START`)]), stop = Number(row[head.indexOf(`${kind}_STOP`)])
      const file = path.join(base, style, `${style}_${kind}.bvh`)
      if (!Number.isFinite(start) || !fs.existsSync(file)) continue
      const got = resampled(fs.readFileSync(file, 'utf8'), { from: start, to: stop, upTo: s100.seconds })
      if (!got) continue
      motion.push([`${id}.bvh`, Buffer.from(got.text)])
      list.push({ id, name: `${style}_${kind}`, file: `${id}.bvh`, seconds: got.seconds, loop: false, words: { en: `${said[style]}, ${en}`, 'zh-CN': `${s100.styles[style]}，${zhKind}` } })
    }
    if (!list.length) continue
    const set = {
      title: { en: `100STYLE · ${style.replace(/([a-z])([A-Z])/g, '$1 $2')}`, 'zh-CN': `100STYLE · ${s100.styles[style]}` },
      description: { en: `One way of moving, walked, run and stood in: ${said[style]}`, 'zh-CN': `一种走法，走、跑与站着的样子：${s100.styles[style]}` },
      sources: s100.sources
    }
    clips += write(name, pack(name, set, { format: 'bvh', skeleton: '100style', clips: list }), motion)
    made++
  }
}

console.log(`${made} action packs, ${clips} actions, in emile/actions/`)
