import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import MessageSettingsForm from "./MessageSettingsForm.vue";

describe("MessageSettingsForm", () => {
  it("populates stored values and defaults for every setting", () => {
    const wrapper = mount(MessageSettingsForm, {
      props: {
        settings: {
          settings: { max_messages: 42 },
          definitions: [
            {
              key: "max_messages",
              label: "Maximum messages",
              default: 100,
              min: 1,
              max: 1000,
            },
            {
              key: "retention_days",
              label: "Retention days",
              default: 30,
              min: 1,
              max: 365,
              unit: "days",
            },
          ],
        },
      },
    });

    const inputs = wrapper.findAll<HTMLInputElement>('input[type="number"]');
    expect(inputs).toHaveLength(2);
    expect(inputs[0]?.element.value).toBe("42");
    expect(inputs[1]?.element.value).toBe("30");
  });
});
