// Replaces the product name in the mobile app's compiled strings for fork releases. It runs on
// Program exit, after GT's precomputeMessages has hashed every message from its English text, so
// translation lookups still find their catalog entries.
const OLD_NAME = /(?:T3|D8) Code/g;
// rebrand.ts writes the brand's name here.
const NEW_NAME = "Unbranded";

module.exports = function rebrandProductName() {
  const swap = (value) => value.replace(OLD_NAME, NEW_NAME);
  return {
    name: "fork-rebrand-product-name",
    visitor: {
      Program: {
        exit(program) {
          program.traverse({
            StringLiteral(path) {
              const next = swap(path.node.value);
              if (next !== path.node.value) {
                path.node.value = next;
                delete path.node.extra;
              }
            },
            TemplateElement(path) {
              const { raw, cooked } = path.node.value;
              if (raw.search(OLD_NAME) !== -1) {
                path.node.value = {
                  raw: swap(raw),
                  cooked: cooked == null ? cooked : swap(cooked),
                };
              }
            },
            JSXText(path) {
              const next = swap(path.node.value);
              if (next !== path.node.value) {
                path.node.value = next;
                delete path.node.extra;
              }
            },
          });
        },
      },
    },
  };
};
