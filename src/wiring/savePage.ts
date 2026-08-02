import { Page } from "playwright";
import { JSDOM } from "jsdom";
import fetchPageList from "./fetchPageList";
import {
  WiringFetchParams,
  WiringTableOfContentsEntry,
} from "./fetchTableOfContents";
import fetchSvg from "./fetchSvg";
import { join, resolve } from "path";
import { writeFile } from "fs/promises";
import { fileExists, sanitizeName } from "../utils";
import fetchBasicPage from "./fetchBasicPage";
import Manifest from "../manifest";

export interface WiringFetchPageParams extends WiringFetchParams {
  vehicleId: string;
  country: string;
}

export default async function savePage(
  params: WiringFetchPageParams,
  doc:
    | (WiringTableOfContentsEntry & { Type: "Page" })
    | (WiringTableOfContentsEntry & { Type: "BasicPage" }),
  browserPage: Page,
  folderPath: string,
  manifest: Manifest
): Promise<void> {
  // Need pageList per docNumber
  // Page lists for "Page" type documents is returned as ["001, "002", "003", etc]

  const pageList = await fetchPageList({
    ...params,
    cell: doc.Number,
    title: doc.Title,
    page: "1",
  });

  await writeFile(
    join(folderPath, "pageList.json"),
    JSON.stringify(pageList, null, 2)
  );

  for (const subPage of pageList) {
    if (typeof subPage !== "string") {
      console.log(`Saving page ${subPage.Text} of ${doc.Title}...`);
      // page is a BasicPagePageListItem, download PDF
      const pdfPath = join(folderPath, `${subPage.Text}.pdf`);

      await fetchBasicPage(pdfPath, params.book);
      continue;
    }

    // The output filename depends on a header element inside the SVG, so it
    // isn't knowable up front. Key on the document/page instead, which also
    // means a completed page costs no request at all on a resumed run.
    const pageKey = `wiring:${doc.Number}:${subPage}`;
    if (manifest.isCompleteKey(pageKey)) {
      console.log(`Skipping page ${subPage} of ${doc.Title} (already saved)`);
      continue;
    }

    console.log(`Saving page ${subPage} of ${doc.Title}...`);

    const svg = await fetchSvg(
      doc.Number,
      subPage,
      params.environment,
      params.vehicleId,
      params.book,
      params.languageCode
    );

    // parse the SVG into a DOM for manipulation
    const dom = new JSDOM(svg);
    const svgElement = dom.window.document.querySelector("svg");
    if (!svgElement) {
      console.error(
        `No SVG element found in Wiring SVG for ${doc.Title} ${subPage}`
      );
      continue;
    }

    svgElement.setAttribute("xmlns", "http://www.w3.org/2000/svg");

    let title = subPage;

    const headerElement = dom.window.document.getElementById("Header");
    if (headerElement) {
      const child = headerElement.firstElementChild;
      if (child && child.textContent) {
        title += ` ${sanitizeName(child.textContent)}`;
      }
    }

    const svgString = dom.serialize();

    // Save the SVG
    const svgPath = join(folderPath, `${title}.svg`);
    await writeFile(svgPath, svgString);

    // Print as PDF
    const pdfPath = join(folderPath, `${title}.pdf`);

    // can't use getSvgUrl here because the SVG is too big
    await browserPage.goto(`file:///${resolve(svgPath)}`);
    await browserPage.pdf({
      path: pdfPath,
      landscape: true,
    });

    // Recorded only after both the SVG and the PDF have landed.
    await manifest.markCompleteKey(pageKey);
  }
}
