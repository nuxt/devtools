import type { LengthValue } from 'lightningcss'
import { Buffer } from 'node:buffer'
import { transform } from 'lightningcss'
import { createGenerator } from 'unocss'
import { describe, expect, it } from 'vitest'
import generatedCSS from '../src/webcomponents/.generated/css'
import { compileCSS, transformCSS } from '../src/webcomponents/scripts/build-css'
import config from '../src/webcomponents/uno.config'

describe('inspect panel CSS', () => {
  it.each([
    ['margin:1rem .5rem -.25rem', 'margin:16px 8px -4px'],
    ['padding:0.57rem', 'padding:9.12px'],
    ['--un-translate-y:2.5rem', '--un-translate-y:40px'],
    ['width:calc(100% - .5rem)', 'width:calc(100% - 8px)'],
    ['height:1REM', 'height:16px'],
    ['height:1rEm', 'height:16px'],
    ['width:1e2rem', 'width:1600px'],
  ])('converts rem lengths in %s', (input, expected) => {
    expect(String(transformCSS(`.panel{${input}}`))).toContain(expected)
  })

  it('converts media queries and clamp bounds while preserving viewport units', () => {
    const css = String(transformCSS('@media (min-width: 40rem) { .panel { font-size: clamp(.75rem, 2vw, 1.25rem) } }'))
    expect(css).toContain('(min-width:640px)')
    expect(css).toContain('12px')
    expect(css).toContain('2vw')
    expect(css).toContain('20px')
  })

  it('preserves strings, URLs, selectors and identifiers containing rem', () => {
    const selector = String.raw`.p-\[0\.57rem\]`
    const css = String(transformCSS(`
      ${selector} {
        content: '1rem';
        background-image: url('/img/1rem.svg');
        --label: lorem;
        --action: remove;
        --x: font-1rem-bold;
        --name: 가1rem;
        padding: 0.57rem;
      }
    `))
    expect(css).toContain(selector)
    expect(css).toContain('content:"1rem"')
    expect(css).toContain('url(/img/1rem.svg)')
    expect(css).toContain('--label:lorem')
    expect(css).toContain('--action:remove')
    expect(css).toContain('--x:font-1rem-bold')
    expect(css).toContain('--name:가1rem')
    expect(css).toContain('padding:9.12px')
  })

  it('converts panel utilities and preserves UnoCSS strings, URLs and identifiers', async () => {
    const generator = await createGenerator(config)
    const { css } = await generator.generate(new Set([
      'p2',
      'p4',
      'text-sm',
      'translate-y-10',
      '[content:"1rem"]',
      '[background-image:url("/img/1rem.svg")]',
      '[--name:가1rem]',
    ]), { preflights: false })
    const compiled = String(transformCSS(css))
    expect(compiled).toContain('.p2{padding:8px}')
    expect(compiled).toContain('.p4{padding:16px}')
    expect(compiled).toContain('.text-sm{font-size:14px;line-height:20px}')
    expect(compiled).toContain('--un-translate-y:40px')
    expect.soft(compiled).toContain('content:"1rem"')
    expect.soft(compiled).toContain('url(/img/1rem.svg)')
    expect(compiled).toContain('--name:가1rem')
  })

  it('ships the compiled CSS with no rem lengths and a 16px host font', async () => {
    const { css } = await compileCSS()
    const remLengths: number[] = []
    const hostFontSizes: LengthValue[] = []
    transform({
      code: css,
      filename: 'style.css',
      visitor: {
        Length(length) {
          if (length.unit === 'rem')
            remLengths.push(length.value)
        },
        Rule: {
          style({ value: { selectors, declarations } }) {
            if (selectors.length !== 1 || selectors[0]?.length !== 1)
              return
            const host = selectors[0][0]
            if (host?.type !== 'pseudo-class' || host.kind !== 'host' || host.selectors)
              return
            for (const decl of declarations.declarations) {
              if (decl.property === 'font-size' && decl.value.type === 'length' && decl.value.value.type === 'dimension')
                hostFontSizes.push(decl.value.value.value)
            }
          },
        },
      },
    })
    expect(remLengths).toEqual([])
    expect(hostFontSizes).toContainEqual({ unit: 'px', value: 16 })
    expect(Buffer.from(generatedCSS).equals(css), 'Regenerate the web component CSS with pnpm build').toBe(true)
  })
})
