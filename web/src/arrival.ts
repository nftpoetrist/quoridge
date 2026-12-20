// How the visitor got to the bridge page. The docs leave a note when they are closed, see docs.ts.
// Coming from there, the page transition brings the bridge in, so it needs no opening of its own.
export const fromDocs = !!sessionStorage.getItem('from-docs');
sessionStorage.removeItem('from-docs');
