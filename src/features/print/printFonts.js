import fontsUrl from "../../styles/fonts.css?url";

export const printFontLink = () =>
  `<link href="${new URL(fontsUrl, window.location.origin).href}" rel="stylesheet">`;
