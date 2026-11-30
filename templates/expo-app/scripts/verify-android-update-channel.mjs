import fs from "node:fs";
import path from "node:path";
import expoConfig from "expo/config";
import configPlugins from "expo/config-plugins";

const ROOT = process.cwd();
const { AndroidConfig: { Manifest }, XML } = configPlugins;

function parseArgs(argv) {
  const options = {};

  for (const argument of argv) {
    if (!argument.startsWith("--") || !argument.includes("=")) {
      throw new Error(`Unsupported argument: ${argument}`);
    }

    const [key, ...valueParts] = argument.slice(2).split("=");
    options[key] = valueParts.join("=");
  }

  return {
    stage: options.stage || "source",
    expectedChannel: options["expected-channel"] || null,
    expectedRuntime: options["expected-runtime"] || null,
  };
}

function read(relativePath) {
  return fs.readFileSync(path.join(ROOT, relativePath), "utf8");
}

async function readManifestChannel(relativePath) {
  const { manifest } = await Manifest.readAndroidManifestAsync(
    path.join(ROOT, relativePath),
  );
  const header = manifest.application?.[0]?.["meta-data"]?.find(
    (item) =>
      item.$?.["android:name"] ===
      "expo.modules.updates.UPDATES_CONFIGURATION_REQUEST_HEADERS_KEY",
  );

  try {
    return JSON.parse(header?.$?.["android:value"])?.["expo-channel-name"] || null;
  } catch {
    return null;
  }
}

function assertEqual(errors, label, actual, expected) {
  if (actual !== expected) {
    errors.push(`${label}=${String(actual)} (expected ${expected})`);
  }
}

function getExpectedChannel(appJson, override) {
  if (override) {
    return override;
  }

  const channel =
    appJson?.expo?.updates?.requestHeaders?.["expo-channel-name"];

  if (typeof channel !== "string" || channel.trim().length === 0) {
    throw new Error(
      "app.json expo.updates.requestHeaders.expo-channel-name must be configured",
    );
  }

  return channel.trim();
}

async function verifySource(appJson, expectedChannel, expectedRuntime) {
  const channel = await readManifestChannel("android/app/src/main/AndroidManifest.xml");
  // Read only the runtime. Android also accepts unrelated empty string resources.
  const xml = await XML.parseXMLAsync(read("android/app/src/main/res/values/strings.xml"));
  const runtimeString = xml?.resources?.string?.find(
    (item) => item.$?.name === "expo_runtime_version",
  );
  const value = runtimeString?._;
  const nativeRuntime = value && runtimeString.$.translatable !== "false"
    ? XML.unescapeAndroidString(value)
    : value;
  const runtime =
    expectedRuntime ||
    await configPlugins.Updates.getRuntimeVersionAsync(
      ROOT,
      expoConfig.getConfig(ROOT, { skipPlugins: true }).exp,
      "android",
    );

  if (!runtime) {
    throw new Error("app.json must configure an Android runtimeVersion");
  }
  const errors = [];

  assertEqual(
    errors,
    "app.json request header",
    appJson?.expo?.updates?.requestHeaders?.["expo-channel-name"],
    expectedChannel,
  );
  assertEqual(
    errors,
    "app.json JS environment",
    appJson?.expo?.extra?.updateChannel,
    expectedChannel,
  );
  assertEqual(
    errors,
    "AndroidManifest native channel",
    channel,
    expectedChannel,
  );
  assertEqual(
    errors,
    "Android runtime",
    nativeRuntime?.trim() || null,
    runtime,
  );

  return errors;
}

async function verifyGenerated(stage, expectedChannel) {
  const relativePath =
    stage === "bundle"
      ? "android/app/build/intermediates/bundle_manifest/release/processApplicationManifestReleaseForBundle/AndroidManifest.xml"
      : "android/app/build/intermediates/packaged_manifests/release/processReleaseManifestForPackage/AndroidManifest.xml";

  if (!fs.existsSync(path.join(ROOT, relativePath))) {
    return [`Generated Android manifest is missing: ${relativePath}`];
  }

  const channel = await readManifestChannel(relativePath);
  const errors = [];
  assertEqual(
    errors,
    `${stage} manifest native channel`,
    channel,
    expectedChannel,
  );
  return errors;
}

async function main() {
  const { stage, expectedChannel: expectedChannelOverride, expectedRuntime } = parseArgs(
    process.argv.slice(2),
  );

  if (!["source", "bundle", "apk"].includes(stage)) {
    throw new Error("stage must be source, bundle, or apk");
  }

  const appJson = JSON.parse(read("app.json"));
  const expectedChannel = getExpectedChannel(
    appJson,
    expectedChannelOverride,
  );
  const errors =
    stage === "source"
      ? await verifySource(appJson, expectedChannel, expectedRuntime)
      : await verifyGenerated(stage, expectedChannel);

  if (errors.length > 0) {
    console.error(`Android OTA ${stage} verification failed:`);
    for (const error of errors) {
      console.error(`- ${error}`);
    }
    process.exit(1);
  }

  console.log(
    `Android OTA ${stage} verification passed: channel=${expectedChannel}`,
  );
}

try {
  await main();
} catch (error) {
  console.error(`Android OTA verification failed: ${error.message}`);
  process.exit(1);
}
