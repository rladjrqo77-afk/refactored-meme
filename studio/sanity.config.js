import { defineConfig } from 'sanity'
import { structureTool } from 'sanity/structure'
import { schemaTypes } from './schemaTypes'

export default defineConfig({
  name: 'kkotbyeol',
  title: '꽃별체험학교',
  projectId: 'xrtgizup',
  dataset: 'production',
  plugins: [structureTool()],
  schema: { types: schemaTypes }
})
