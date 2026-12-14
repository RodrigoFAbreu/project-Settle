import { describe, expect, it } from 'vitest'
import {
  misreadTotalVariants,
  repairLineText,
  trimNoiseTail,
} from './lineRepair.ts'

describe('repairLineText', () => {
  it('restores a leading zero in front of a multiplication sign', () => {
    expect(repairLineText('DELICIA DE MACA ,75 X 4 3,00 A')).toBe(
      'DELICIA DE MACA 0,75 X 4 3,00 A',
    )
  })

  it('restores a lost decimal separator when the arithmetic closes', () => {
    expect(repairLineText('PREPARADO CARNE PIC. 11,69 2 2338 B')).toBe(
      'PREPARADO CARNE PIC. 11,69 x 2 23,38 B',
    )
    expect(repairLineText('PREPARADO CARNE PIC. 11,69 x 2 2338 B')).toBe(
      'PREPARADO CARNE PIC. 11,69 x 2 23,38 B',
    )
    expect(repairLineText('Deposito 0,10 8 080F')).toBe(
      'Deposito 0,10 x 8 0,80F',
    )
  })

  it('restores a digit lost from a total the arithmetic gives', () => {
    expect(repairLineText('PREPARADO CARNE PIC.11,69 2 2,38 B')).toBe(
      'PREPARADO CARNE PIC.11,69 2 23,38 B',
    )
    expect(repairLineText('ARROZ AGULHACIGALA 1,64 2 28 B')).toBe(
      'ARROZ AGULHACIGALA 1,64 2 3,28 B',
    )
    expect(repairLineText('PAO 1,29 x 3 3,90 A')).toBe('PAO 1,29 x 3 3,90 A')
  })

  it('restores the separator of a discount amount', () => {
    expect(repairLineText('Promoção 078')).toBe('Promoção 0,78')
    expect(repairLineText('Desconto Cartão -150')).toBe('Desconto Cartão -1,50')
    expect(repairLineText('Promoção 0,78')).toBe('Promoção 0,78')
    expect(repairLineText('Mesa 7 Pessoas 450')).toBe('Mesa 7 Pessoas 450')
  })

  it('leaves a total that does not match the unit price and quantity', () => {
    expect(repairLineText('PREPARADO 11,69 2 2339 B')).toBe(
      'PREPARADO 11,69 2 2339 B',
    )
    expect(repairLineText('BEBIDA 129 A')).toBe('BEBIDA 129 A')
    expect(repairLineText('PAO 1,29 A')).toBe('PAO 1,29 A')
  })
})

describe('trimNoiseTail', () => {
  const trim = (name: string) => trimNoiseTail(name.split(' ')).join(' ')

  it('removes mirrored show-through text after a name', () => {
    expect(trim('PEPINOS AGRIDOCE bSTS')).toBe('PEPINOS AGRIDOCE')
    expect(trim('Coca Cola Zero 02 teis msboq 2ot')).toBe('Coca Cola Zero')
    expect(trim('Deposito bi qqAB ošinigo su2')).toBe('Deposito')
    expect(trim('BATATAS RUSTICAS E 7L9')).toBe('BATATAS RUSTICAS E')
  })

  it('keeps names that are real', () => {
    for (const name of [
      'MonsterUltraWhite Se',
      'Pão de Forma',
      'LEITE MEIO GORDO 1L',
      'AGUA 1.5L',
      'MORTADELA C/AZEITONAS FATIA',
      'Coca Cola Zero',
      'Bolo de cenoura',
      'Iogurte Grego 4x120g',
      'Cerveja Sagres 6x33cl',
      'BATATA AOS cUBOS',
      'LEITE ACORES mEIO GORDO',
    ]) {
      expect(trim(name)).toBe(name)
    }
  })

  it('keeps one token', () => {
    expect(trimNoiseTail(['2ot'])).toEqual(['2ot'])
  })
})

describe('misreadTotalVariants', () => {
  it('offers the product when one quantity gives the total with a digit misread', () => {
    expect(misreadTotalVariants('ARROZ AGULHA CIGALA 1,64 2,28 B')).toEqual([
      'ARROZ AGULHA CIGALA 1,64 3,28 B',
    ])
  })

  it('offers nothing for a real total or an ambiguous one', () => {
    expect(misreadTotalVariants('ARROZ 1,64 3,28 B')).toEqual([])
    expect(misreadTotalVariants('CAFE 1,00 2,31 A')).toEqual([])
    expect(misreadTotalVariants('PAO 0,89 1,99 A')).toEqual([])
    // Offered, not applied: the caller keeps the printed total unless the
    // receipt's own total says otherwise.
    expect(misreadTotalVariants('Imperial 2,20 4,50')).toEqual([
      'Imperial 2,20 4,40',
    ])
  })
})
