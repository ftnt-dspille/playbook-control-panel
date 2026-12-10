"use strict";

module.exports = {
  testEnvironment: "jsdom",
  testEnvironmentOptions: {
    url: "http://localhost/playbookControlPanel-dev/",
  },
  testMatch: ["<rootDir>/tests/**/*.test.js"],
};
