// obsws.mjs <command>: setup <title part> | start | stop | status | shot <file>. Drives OBS over obs-websocket on this VM.
const [, , command, arg] = process.argv
const ws = new WebSocket('ws://127.0.0.1:4455')
await new Promise((r, j) => {
  ws.onopen = r
  ws.onerror = () => j(new Error('OBS websocket is not reachable'))
})
const waiting = new Map()
let ready
const identified = new Promise((r) => (ready = r))
let id = 0
ws.onmessage = ({ data }) => {
  const m = JSON.parse(data)
  if (m.op === 0) ws.send(JSON.stringify({ op: 1, d: { rpcVersion: 1 } }))
  if (m.op === 2) ready()
  if (m.op === 7) {
    waiting.get(m.d.requestId)?.(m.d)
    waiting.delete(m.d.requestId)
  }
}
await identified
const call = async (requestType, requestData = {}) => {
  const requestId = String(++id)
  const answer = await new Promise((r) => {
    waiting.set(requestId, r)
    ws.send(
      JSON.stringify({ op: 6, d: { requestType, requestId, requestData } }),
    )
  })
  if (!answer.requestStatus.result)
    throw new Error(
      `${requestType}: ${answer.requestStatus.comment ?? answer.requestStatus.code}`,
    )
  return answer.responseData ?? {}
}
const status = async () => {
  const s = await call('GetRecordStatus')
  return {
    active: s.outputActive,
    timecode: s.outputTimecode,
    bytes: s.outputBytes,
  }
}
if (command === 'setup') {
  const scenes = (await call('GetSceneList')).scenes.map((s) => s.sceneName)
  if (!scenes.includes('QA')) await call('CreateScene', { sceneName: 'QA' })
  await call('SetCurrentProgramScene', { sceneName: 'QA' })
  const inputs = (await call('GetInputList')).inputs
  if (!inputs.some((i) => i.inputName === 'window'))
    await call('CreateInput', {
      sceneName: 'QA',
      inputName: 'window',
      inputKind: 'screen_capture',
      inputSettings: { type: 1, show_cursor: true, show_hidden_windows: true },
      sceneItemEnabled: true,
    })
  await new Promise((r) => setTimeout(r, 1500))
  const items = (
    await call('GetInputPropertiesListPropertyItems', {
      inputName: 'window',
      propertyName: 'window',
    })
  ).propertyItems
  const found = items.filter((i) => i.itemName.includes(arg))
  console.log('windows', JSON.stringify(found))
  if (found.length !== 1) {
    // Of two windows the first would be recorded, whichever that is.
    console.log(`${found.length} windows hold this title part; name more of it`)
    process.exit(1)
  }
  // The devices of the whole program go into every recording, whichever scene it shows.
  for (const i of inputs.filter((i) => /audio/i.test(i.inputKind)))
    await call('SetInputMute', { inputName: i.inputName, inputMuted: true })
  await call('SetInputSettings', {
    inputName: 'window',
    inputSettings: {
      type: 1,
      window: found[0].itemValue,
      show_hidden_windows: true,
      show_cursor: true,
    },
    overlay: true,
  })
  await new Promise((r) => setTimeout(r, 2500))
  const { sceneItems } = await call('GetSceneItemList', { sceneName: 'QA' })
  const item = sceneItems.find((s) => s.sourceName === 'window')
  const t = item.sceneItemTransform
  const even = (n) => Math.floor(n / 2) * 2
  const w = even(t.sourceWidth),
    h = even(t.sourceHeight)
  console.log('source', t.sourceWidth, t.sourceHeight)
  if (w && h) {
    await call('SetVideoSettings', {
      baseWidth: w,
      baseHeight: h,
      outputWidth: w,
      outputHeight: h,
      fpsNumerator: 30,
      fpsDenominator: 1,
    })
    await call('SetSceneItemTransform', {
      sceneName: 'QA',
      sceneItemId: item.sceneItemId,
      sceneItemTransform: {
        positionX: 0,
        positionY: 0,
        rotation: 0,
        scaleX: 1,
        scaleY: 1,
        cropLeft: 0,
        cropRight: 0,
        cropTop: 0,
        cropBottom: 0,
        boundsType: 'OBS_BOUNDS_NONE',
      },
    })
  }
  console.log('video', JSON.stringify(await call('GetVideoSettings')))
} else if (command === 'start') {
  await call('StartRecord')
  await new Promise((r) => setTimeout(r, 1500))
  console.log(JSON.stringify(await status()))
} else if (command === 'stop')
  console.log(JSON.stringify(await call('StopRecord')))
else if (command === 'shot') {
  const { imageData } = await call('GetSourceScreenshot', {
    sourceName: 'QA',
    imageFormat: 'jpg',
    imageWidth: 1000,
  })
  ;(await import('node:fs')).writeFileSync(
    arg,
    Buffer.from(imageData.split(',')[1], 'base64'),
  )
  console.log('saved')
} else
  console.log(
    JSON.stringify({
      ...(await status()),
      version: (await call('GetVersion')).obsVersion,
    }),
  )
ws.close()
