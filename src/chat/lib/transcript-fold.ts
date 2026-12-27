export function fold(text: string) {
  return text.replace(/[‘’‚‛′‵‹›＇]/g, "'").replace(/[“”„‟″‶«»＂]/g, '"').toLocaleLowerCase().replaceAll('ς', 'σ');
}

export function foldedQuery(input:string){
 return input.trim() && new TextEncoder().encode(input).length <= 2048 ? fold(input) : '';
}
