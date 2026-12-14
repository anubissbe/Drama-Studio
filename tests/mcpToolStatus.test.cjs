// MCP write tools preview unless previewOnly is false, and status fields say
// what really happened: lookups do not "apply", plans are not failures.
const test = require('node:test')
const assert = require('node:assert/strict')

const { createComfyStudioMcpServer } = require('../electron/mcpServer')

function snapshot() {
  const timeline = {
    id: 'timeline-1',
    name: 'Main',
    duration: 10,
    fps: 24,
    width: 1920,
    height: 1080,
    playheadPosition: 0,
    tracks: [
      { id: 'video-1', name: 'Video 1', type: 'video' },
      { id: 'audio-1', name: 'Audio 1', type: 'audio' },
    ],
    clips: [
      { id: 'clip-1', type: 'video', trackId: 'video-1', startTime: 0, duration: 4, name: 'Shot', enabled: true },
      { id: 'text-1', type: 'text', trackId: 'video-1', startTime: 4, duration: 2, name: 'Title', textProperties: { text: 'Hi' } },
    ],
    markers: [{ id: 'marker-1', time: 2, label: 'keep', color: '#22c55e' }],
  }
  return {
    app: { name: 'Drama Studio' },
    project: { id: 'p1', name: 'Test', path: 'C:/test/p1', width: 1920, height: 1080, fps: 24 },
    timelines: [{ id: timeline.id, name: timeline.name }],
    currentTimeline: timeline,
    assets: [],
    folders: [],
  }
}

function server() {
  const writes = []
  const mcp = createComfyStudioMcpServer({
    performAction: async ({ action, payload }) => {
      if (payload?.previewOnly === true) return { previewOnly: true, action, plan: {} }
      writes.push(action)
      return { success: true, clip: { id: 'new-clip' }, track: { id: 'new-track' } }
    },
  })
  mcp.updateSnapshot(snapshot())
  return { mcp, writes }
}

const parse = (result) => JSON.parse(result.content[0].text)

const SWEEP = [
  ['add_text_clip', { text: 'Sweep', startSeconds: 0, durationSeconds: 2 }],
  ['add_shape_clip', { shape: 'rectangle', startSeconds: 0, durationSeconds: 2 }],
  ['update_text_clip', { clipId: 'text-1', text: 'Changed' }],
  ['add_timeline_markers', { markers: [{ timeSeconds: 1, label: 'm' }] }],
  ['set_clips_enabled', { clipIds: ['clip-1'], enabled: false }],
  ['add_track', { type: 'video' }],
  ['set_clip_label_color', { clipIds: ['clip-1'], color: '#f97316' }],
  ['set_timeline_marker_properties', { markerIds: ['marker-1'], label: 'renamed' }],
  ['remove_timeline_markers', { markerIds: ['marker-1'] }],
  ['duplicate_clip', { clipId: 'clip-1' }],
]

test('write tools left without previewOnly only preview, like delete_clips and move_clips', async () => {
  for (const [name, args] of SWEEP) {
    const { mcp, writes } = server()
    const result = await mcp.callTool(name, args)
    assert.notEqual(result.isError, true, `${name}: ${result.content[0].text}`)
    assert.equal(parse(result).previewOnly, true, name)
    assert.deepEqual(writes, [], `${name} must not write without previewOnly: false`)
  }
})

test('write tools apply with previewOnly: false, and their schemas say preview is the default', async () => {
  for (const [name, args] of SWEEP) {
    const { mcp, writes } = server()
    const result = await mcp.callTool(name, { ...args, previewOnly: false })
    assert.notEqual(result.isError, true, `${name}: ${result.content[0].text}`)
    assert.deepEqual(writes, [name], name)
    const tool = mcp.tools.find((item) => item.name === name)
    assert.match(tool.inputSchema.properties.previewOnly.description, /Defaults to true/, name)
  }
})

test('read-only renderer tools do not report "applied" or previewOnly', async () => {
  for (const name of ['motion_list_recipes', 'motion_get_state', 'get_generation_queue_status']) {
    const mcp = createComfyStudioMcpServer({ performAction: async () => ({ jobs: [] }) })
    mcp.updateSnapshot(snapshot())
    const body = parse(await mcp.callTool(name, {}))
    assert.equal(body.readOnly, true, name)
    assert.equal(body.previewOnly, undefined, name)
    assert.doesNotMatch(body.message, /applied/, name)
  }
})

test('a create_project or duplicate_project plan is not reported as a failure', async () => {
  for (const name of ['create_project', 'duplicate_project']) {
    const mcp = createComfyStudioMcpServer({ performAction: async ({ payload }) => ({ previewOnly: payload.previewOnly, plan: { name: 'x' } }) })
    mcp.updateSnapshot(snapshot())
    const body = parse(await mcp.callTool(name, { name: 'x' }))
    assert.equal(body.success, undefined, name)
    assert.equal(body.previewOnly, true, name)
    assert.equal(body.suggestedApplyCall.arguments.previewOnly, false, name)
  }
})
