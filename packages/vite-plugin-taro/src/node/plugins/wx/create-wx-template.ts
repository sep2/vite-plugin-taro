import { UnRecursiveTemplate } from '@tarojs/shared/dist/template.js'
import { components as wxComponents } from 'vite-plugin-taro-runtime/plugin-platform-weapp/runtime-utils'
import { recursiveMerge } from '../mini/skeleton/recursive-merge.ts'

type ComponentAttributes = Record<string, string>
type ComponentDefinitions = Record<string, ComponentAttributes>
type ComponentAlias = ComponentAttributes & Readonly<{ _num: string }>
type TemplatePage = Readonly<{
    content: Record<string, unknown>
    path: string
}>

/** Reuse the component's attribute table unless it conflicts with Taro's generated IDs. */
function withoutNodeIds(attributes: ComponentAttributes): ComponentAttributes {
    if ('id' in attributes || 'data-sid' in attributes) {
        const { id: _id, 'data-sid': _sid, ...props } = attributes
        return props
    }
    return attributes
}

class WxTemplate extends UnRecursiveTemplate {
    supportXS = true
    Adapter = {
        if: 'wx:if',
        else: 'wx:else',
        elseif: 'wx:elif',
        for: 'wx:for',
        forItem: 'wx:for-item',
        forIndex: 'wx:for-index',
        key: 'wx:key',
        xs: 'wxs',
        type: 'weapp'
    }

    /** Taro moves Page-owned native components out of the recursive host-template table. */
    readonly transferComponents: ComponentDefinitions = {}

    constructor() {
        super()
        this.nestElements.set('root-portal', 3)
    }

    buildXsTemplate(filePath: string | undefined): string {
        return `<wxs module="xs" src="${filePath ?? './utils'}.wxs" />`
    }

    /** Glass-easel takes the first binding. Keep Taro's generated IDs on physical elements only. */
    protected buildComponentAttrs(attributes: ComponentAttributes, name: string): string {
        return super.buildComponentAttrs(withoutNodeIds(attributes), name, name !== 'block')
    }

    /** Event aliases can produce the same WXML name; Taro supplies the native node IDs separately. */
    protected getThirdPartyAttrNames(attributes: Set<string>): string[] {
        const names = new Set(super.getThirdPartyAttrNames(attributes))
        return [...names].filter((name) => name !== 'id' && name !== 'data-sid')
    }

    /** Skyline supplies its native padding default; the shared template forwards explicit values. */
    protected modifyCompProps = (name: string, attributes: ComponentAttributes): ComponentAttributes => {
        return name === 'scroll-view' ? { ...attributes, padding: '' } : attributes
    }

    createMiniComponents(components: ComponentDefinitions): ComponentDefinitions {
        const result = super.createMiniComponents(components)

        // These records move to the Page template and therefore intentionally leave the recursive component registry.
        this.transferComponents['page-meta'] = result['page-meta']
        this.transferComponents['navigation-bar'] = result['navigation-bar']
        delete result['page-meta']
        delete result['navigation-bar']

        return result
    }

    protected replacePropName(
        name: string,
        value: string,
        componentName: string,
        componentAlias: ComponentAlias
    ): string {
        if (value === 'eh') {
            const lowerCaseName = name.toLowerCase()
            return lowerCaseName === 'bindlongtap' && componentName !== 'canvas' ? 'bindlongpress' : lowerCaseName
        }
        if (componentName === 'share-element' && value === `i.${componentAlias.mapkey}`) {
            return 'key'
        }
        return name
    }

    /** Upstream invokes this retained callback while assembling each component template. */
    protected modifyTemplateResult = (result: string, nodeName: string): string => {
        return nodeName === 'keyboard-accessory' ? '' : result
    }

    buildPageTemplate = (baseTemplatePath: string, page: TemplatePage | undefined): string => {
        const pageMetaTemplate = page?.content.enablePageMeta ? this.buildPageMeta(baseTemplatePath) : ''
        return `<import src="${baseTemplatePath}"/>${pageMetaTemplate}
<template is="taro_tmpl" data="{{${this.dataKeymap('root:root')}}}" />`
    }

    private buildPageMeta(baseTemplatePath: string): string {
        const pageMetaAttributes = this.buildTransferredAttributes('page-meta', 'pageMeta.')
        const navigationBarAttributes = this.buildTransferredAttributes('navigation-bar', 'navigationBar.')
        return `
<wxs module="xs" src="${baseTemplatePath.replace('base.wxml', 'utils.wxs')}" />
<page-meta data-sid="{{pageMeta.sid}}" ${pageMetaAttributes}>
  <navigation-bar ${navigationBarAttributes}/>
</page-meta>`
    }

    private buildTransferredAttributes(componentName: string, dataPath: string): string {
        return Object.entries(this.transferComponents[componentName])
            .map(([name, value]) => `${name}="${value === 'eh' ? value : `{{${value.replace('i.', dataPath)}}}`}" `)
            .join('')
    }
}

/** Creates the Taro WX template implementation without loading its CLI platform package. */
export function createWxTemplate(): UnRecursiveTemplate {
    const template = new WxTemplate()

    // Taro's template registry and sets are retained mutable configuration assembled once for this generated skeleton.
    template.mergeComponents({ helper: { recursiveMerge } }, wxComponents)
    template.voidElements.add('voip-room')
    template.voidElements.add('native-slot')
    template.focusComponents.add('editor')

    return template
}
