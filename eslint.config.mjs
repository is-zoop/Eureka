import coreWebVitals from "eslint-config-next/core-web-vitals";
import typescript from "eslint-config-next/typescript";

const eslintConfig = [
  { ignores: [".cache/**", ".tmp/**", "public/vendor/**", "desktop/resources/**", "desktop/.build-home/**", "desktop/src-tauri/target/**"] },
  ...coreWebVitals,
  ...typescript,
  {
    rules: {
      "react-hooks/immutability": "off",
      "react-hooks/refs": "off",
      "react-hooks/set-state-in-effect": "off",
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "JSXOpeningElement[name.type='JSXIdentifier'][name.name=/^(?!iframe$)(?:[a-z][a-z0-9-]*|Button)$/] > JSXAttribute[name.name='title']",
          message:
            "Do not use native HTML `title` for tooltips. Use `LabelTooltip` or `Tooltip` from `@/components/ui/tooltip` instead.",
        },
      ],
    },
  },
];

export default eslintConfig;
