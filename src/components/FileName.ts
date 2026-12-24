import { type FunctionalComponent, h } from 'vue'
import { showName } from '@/lib/showName'

/** A file name or path that can't change the text around it, and that the browser doesn't translate. */
const FileName: FunctionalComponent<{ name: string }> = ({ name }) => h('bdi', { translate: 'no' }, showName(name))
FileName.props = ['name']

export default FileName
