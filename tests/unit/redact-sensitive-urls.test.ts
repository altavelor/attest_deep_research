import { redactSensitiveData, redactSensitiveText } from "@shared/redactSensitiveData";

describe("redactSensitiveData URL boundaries", () => {
  it("leaves a quoted URL intact instead of swallowing the closing quote", () => {
    const line = '{"url":"https://en.wikipedia.org/wiki/Alphabet_Inc.","title":"x"}';

    expect(redactSensitiveData(line)).toBe(line);
    expect(String(redactSensitiveData(line))).not.toContain("%22");
  });

  it("keeps redacting secrets inside a quoted URL's query", () => {
    const line = '{"url":"https://api.example.com/v1?api_key=SECRET&page=2"}';
    const redacted = String(redactSensitiveData(line));

    expect(redacted).not.toContain("SECRET");
    expect(redacted).toContain("api_key=[redacted]");
    expect(redacted.endsWith('"}')).toBe(true);
  });

  it("does not eat the closing quote of a bearer token", () => {
    const line = '{"authorization":"Bearer abc123","next":"keep"}';
    const redacted = String(redactSensitiveData(line));

    expect(redacted).not.toContain("abc123");
    expect(redacted).toBe('{"authorization":"Bearer [redacted]","next":"keep"}');
  });

  it("still stops a bare URL at whitespace", () => {
    const redacted = String(redactSensitiveData("see https://example.com/a?token=T then stop"));

    expect(redacted).not.toContain("=T ");
    expect(redacted).toContain(" then stop");
  });
});

describe("redactSensitiveData with data URLs", () => {
  it("drops the base64 payload of a data URL and keeps its media type", () => {
    const line = '{"url":"data:image/png;base64,iVBORw0KGgo+/=","next":"keep"}';

    expect(redactSensitiveData(line)).toBe(
      '{"url":"data:image/png;base64,[redacted]","next":"keep"}',
    );
  });
});

describe("redactSensitiveData with apostrophes in URLs", () => {
  it("runs the URL redactor over the whole URL when it contains an apostrophe", () => {
    const line = "https://api.example.com/search?q=o'brien&api_key=SECRET";
    const redacted = String(redactSensitiveData(line));

    expect(redacted).not.toContain("SECRET");
    expect(redacted).toContain("%27brien");
    expect(decodeURIComponent(redacted)).toContain("q=o'brien");
  });
});

describe("redactSensitiveText", () => {
  it.each([
    ['{"api_key":"sk-live-\\"abc","ok":true}', '{"api_key":"[redacted]","ok":true}'],
    ["Authorization: Basic dXNlcjpwYXNz", "Authorization=[redacted]"],
    [
      'clientSecret: abc {"refreshToken":"xyz"}',
      'clientSecret=[redacted] {"refreshToken":"[redacted]"}',
    ],
    [
      '{"password": 123456, "pin_token": true, "note"',
      '{"password": "[redacted]", "pin_token": "[redacted]", "note"',
    ],
    [
      '{"password": "x", "token": "Bearer sk-abc123\\',
      '{"password": "[redacted]", "token": "Bearer [redacted]"',
    ],
    ['{"api_key": "sk-abc\n\nrest', '{"api_key": "[redacted]"'],
    ['{"a_key": "ab', '{"a_key": "ab'],
  ])("removes the credential of %s", (text, redacted) => {
    expect(redactSensitiveText(text)).toBe(redacted);
  });
});
