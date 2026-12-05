import type { LatinLanguage } from './scripts'

/**
 * 拉丁语种停用词表。
 *
 * 仅用于本地同语种判断，不是完整的语言学分词表；命中率只作为启发式分数。
 */
const EN_STOPWORDS = new Set(
  (
    'the be to of and a in that have i it for not on with he as you do at ' +
    'this but his by from they we say her she or an will my one all would ' +
    'there their what so up out if about who get which go me when make can ' +
    'like time no just him know take people into year your good some could ' +
    'them see other than then now look only come its over think also back ' +
    'after use two how our work first well way even new want because any ' +
    'these give day most us is are was were has had been am does did should ' +
    'may might must shall very more such between through during before ' +
    'under again further once here where why while both few many much each ' +
    'every either neither'
  ).split(' '),
)

const FR_STOPWORDS = new Set(
  (
    'le la les un une des du de et est en que qui dans pour pas au aux avec ' +
    'ce cette ces cet il elle ils elles nous vous je tu on se son sa ses ' +
    'mais ou où par sur comme plus ne y être avoir fait faire très aussi ' +
    'tout tous sans sous entre leur leurs notre votre mon ma mes ton ta tes ' +
    'lui même déjà été ça à a si non'
  ).split(' '),
)

const DE_STOPWORDS = new Set(
  (
    'der die das den dem des ein eine einer eines einem einen und oder aber ' +
    'ist sind war waren sein nicht mit von zu zum zur im in am an auf für ' +
    'aus bei nach über unter vor zwischen durch gegen ohne um als auch es ' +
    'er sie wir ihr ich du man sich mein dein unser euer dieser diese ' +
    'dieses jener keine kein mehr sehr nur noch schon wie was wer wo wann ' +
    'warum dass ob wenn weil damit werden wurde hat haben hatte kann können ' +
    'muss müssen soll sollen will wollen mag machen macht'
  ).split(' '),
)

const ES_STOPWORDS = new Set(
  (
    'el la los las un una unos unas de del y o pero es son era eran ser ' +
    'estar está están no con por para en al a que como más muy también todo ' +
    'todos su sus mi mis tu tus nuestro se le les lo me te nos os yo tú él ' +
    'ella nosotros usted ustedes ellos ellas este esta estos estas ese esa ' +
    'esos esas hay ha han había fue fueron puede pueden cuando donde porque ' +
    'si sin sobre entre hasta desde durante contra según qué cómo dónde más ' +
    'también sí'
  ).split(' '),
)

export const LATIN_STOPWORDS: Readonly<Record<LatinLanguage, ReadonlySet<string>>> = {
  en: EN_STOPWORDS,
  fr: FR_STOPWORDS,
  de: DE_STOPWORDS,
  es: ES_STOPWORDS,
}
