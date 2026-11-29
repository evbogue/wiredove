// Persist disposable fixtures through the application and Node APDS APIs.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

export async function ingestRecoveryFixtures({ fixtures, origin, apdsOrigin, images }) {
  const inventory = JSON.parse(await fs.readFile(path.join(fixtures, 'inventory.json'), 'utf8'))
  const records = JSON.parse(await fs.readFile(path.join(fixtures, 'records.json'), 'utf8'))
  for (const record of records) {
    const response = await fetch(origin + '/api/application', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(record),
    })
    assert.equal(response.status, 200)
    const saved = await response.json()
    assert.equal(saved.saved, true)
    assert.equal(saved.id, record.id)
  }
  const legacy = inventory.media.anblob_audio
  const response = await fetch(`${origin}/blobs/${encodeURIComponent(legacy.id)}`, {
    method: 'PUT', body: await fs.readFile(path.join(fixtures, legacy.path)),
  })
  assert.equal(response.status, 204)
  const blocks = path.join(fixtures, 'andfs/blocks')
  for (const hash of await fs.readdir(blocks)) {
    const result = await fetch(apdsOrigin + '/andfs/blocks/' + hash, {
      method: 'PUT', body: await fs.readFile(path.join(blocks, hash))
    })
    assert.equal(result.status, 201)
  }
  const mimes = { inline_image: 'image/png', profile_original: 'image/png', profile_crop: 'image/png', audio: 'audio/wav', video: 'video/mp4' }
  for (const [kind, hash] of Object.entries(inventory.media.andfs)) {
    const manifest = JSON.parse(await fs.readFile(path.join(fixtures, 'andfs/blocks', hash), 'utf8'))
    const metadata = await fetch(apdsOrigin + '/andfs/media/' + hash, {
      method: 'PUT', body: JSON.stringify({
        andfs: hash, mime: mimes[kind], media_size: manifest.size, author: inventory.authors.alice,
      })
    })
    assert.equal(metadata.status, 201)
  }
  await fs.mkdir(images, { recursive: true })
  await fs.copyFile(path.join(fixtures, inventory.media.apds_image.path),
    path.join(images, encodeURIComponent(inventory.media.apds_image.hash) + '.dataurl'))
}
