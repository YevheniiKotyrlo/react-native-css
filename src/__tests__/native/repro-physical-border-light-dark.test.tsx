// Records, for each declaration below, the rules the compiler writes for `.card` and the style a rendered View receives
// in the light and the dark scheme. reproduce.mjs runs this file and reads the record it writes to REPRODUCE_RECORD.
import { writeFileSync } from "node:fs";

import { act, render, screen } from "@testing-library/react-native";
import { compile } from "react-native-css/compiler";
import { View } from "react-native-css/components/View";
import { registerCSS, testID } from "react-native-css/jest";
import { colorScheme } from "react-native-css/runtime";

const declarations = [
  "border: 2px solid light-dark(#2266ee, #66aaff)",
  "border-top: 2px solid light-dark(#2266ee, #66aaff)",
  "border-right: 2px solid light-dark(#2266ee, #66aaff)",
  "border-bottom: 2px solid light-dark(#2266ee, #66aaff)",
  "border-left: 2px solid light-dark(#2266ee, #66aaff)",
  "border-color: light-dark(#2266ee, #66aaff) red",
  "border-top-color: light-dark(#2266ee, #66aaff)",
];

const record: {
  declaration: string;
  rules: unknown[];
  light: unknown;
  dark: unknown;
}[] = [];

function renderedStyle(): unknown {
  return (
    (screen.getByTestId(testID).props as { style?: unknown }).style ?? null
  );
}

afterAll(() => {
  const file = process.env.REPRODUCE_RECORD as string | undefined;
  if (file) writeFileSync(file, JSON.stringify(record));
});

test.each(declarations)("%s", (declaration) => {
  // `color-scheme: light dark` lets light-dark() follow the dark scheme, as a browser needs it to.
  const css = `.card { color-scheme: light dark; ${declaration}; }`;
  const rules = (compile(css).stylesheet().s ?? [])
    .filter((rule) => rule[0] === "card")
    .flatMap((rule) => rule[1]);

  registerCSS(css, { debug: false });
  render(<View testID={testID} className="card" />);
  act(() => {
    colorScheme.set("light");
  });
  const light = renderedStyle();
  act(() => {
    colorScheme.set("dark");
  });
  const dark = renderedStyle();

  record.push({ declaration, rules, light, dark });
});
