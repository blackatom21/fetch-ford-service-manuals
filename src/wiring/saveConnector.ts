import { WiringFetchPageParams } from "./savePage";
import { WiringTableOfContentsEntry } from "./fetchTableOfContents";
import { Page } from "playwright";
import fetchConnectorList from "./fetchConnectorList";
import { fileExists, sanitizeName } from "../utils";
import { join } from "path";
import { writeFile } from "fs/promises";
import Manifest from "../manifest";
import { pace } from "../client";

export default async function saveConnector(
  params: WiringFetchPageParams,
  doc: WiringTableOfContentsEntry & { Type: "Connectors" },
  browserPage: Page,
  folderPath: string,
  manifest: Manifest
): Promise<void> {
  const connectors = await fetchConnectorList(params);

  await writeFile(
    join(folderPath, "connectors.json"),
    JSON.stringify(connectors, null, 2)
  );

  for (const connector of connectors) {
    let title = `${sanitizeName(connector.Desc)} - ${connector.Name}`;
    if (title.length > 200) {
      title = `${title.slice(0, 150)} (truncated) - ${connector.Name}`;
    }
    const path = join(folderPath, `${title}.pdf`);

    if (manifest.isComplete(path) && (await fileExists(path))) {
      console.log(
        `Skipping connector ${connector.Desc} (${connector.Name}), already saved`
      );
      continue;
    }

    console.log(`Saving connector ${connector.Desc} (${connector.Name})...`);

    const url = new URL(
      "https://www.fordtechservice.dealerconnection.com/wiring/face/"
    );
    url.searchParams.set("book", params.book);
    url.searchParams.set("vehicleId", params.vehicleId);
    url.searchParams.set("cell", doc.Number);
    url.searchParams.set("item", connector.FaceView);
    url.searchParams.set("bookType", params.bookType);
    url.searchParams.set("languageCode", params.languageCode);

    try {
      // These navigations hit live PTS directly and bypass the Axios client,
      // so they need to be paced explicitly or they'd ignore the throttle.
      await pace();
      await browserPage.goto(url.toString(), { waitUntil: "domcontentloaded" });
      await browserPage.waitForSelector("table.pintable");
    } catch (e) {
      console.error(
        `Error loading connector ${connector.Desc} (${connector.Name}), skipping...`
      );
      await browserPage.waitForTimeout(500);
      continue;
    }

    // wait up to 150ms for the page to finish loading.
    // if the timeout is hit, Playwright throws an error
    // which doesn't matter here.
    try {
      await browserPage.waitForLoadState("networkidle", { timeout: 150 });
    } catch {
      // pass
    }

    // Click the "Terminal Part" button if it exists
    await browserPage.evaluate(
      'document.getElementById("TerminalPartBtn")?.click()'
    );

    await browserPage.pdf({
      path: path,
      landscape: true,
    });

    await manifest.markComplete(path);
  }
}
