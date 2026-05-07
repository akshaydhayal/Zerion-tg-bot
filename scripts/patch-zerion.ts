import fs from "fs";
import path from "path";

const targetFile = path.resolve(process.cwd(), "node_modules/zerion-cli/cli/utils/trading/swap.js");

if (fs.existsSync(targetFile)) {
  let content = fs.readFileSync(targetFile, "utf-8");

  // The faulty code in zerion-cli omits the `to` field if the sender and receiver are the same.
  // The Zerion API was updated to require `to` in all swap quotes.
  // We patch it here during install so deployments work seamlessly.
  const regex = /if\s*\(\s*outputReceiver\s*&&\s*outputReceiver\s*!==\s*walletAddress\s*\)\s*\{\s*params\.to\s*=\s*outputReceiver;\s*\}/;
  const fixedLogic = `if (outputReceiver) {\n    params.to = outputReceiver;\n  }`;

  if (regex.test(content)) {
    content = content.replace(regex, fixedLogic);
    fs.writeFileSync(targetFile, content, "utf-8");
    console.log("✅ Successfully patched zerion-cli API bug for swaps.");
  } else if (content.includes(fixedLogic)) {
    console.log("✅ zerion-cli is already patched.");
  } else {
    console.log("⚠️ Could not find the expected code in zerion-cli to patch. It might have been updated by the maintainers.");
  }
} else {
  console.log("⚠️ node_modules/zerion-cli not found. Skipping patch.");
}
