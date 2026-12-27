// The glass renderer reads this property with a WebKit fallback. It isn't
// included in the DOM declarations shipped with TypeScript 5.6.
interface CSSStyleDeclaration {
  boxDecorationBreak: string;
}
