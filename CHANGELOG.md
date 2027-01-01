# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

### Added

- Mitsubishi Heavy Industries air conditioners fitted with an MHI-AC-Ctrl board,
  over the MQTT broker of the user: on/off, mode, setpoint (18 to 30 °C), fan,
  up/down and left/right vanes, room, outdoor and probe temperatures, error code.
- Commands off by default, except turning off; each one sent once and confirmed
  by the state the board publishes back.
- Old values kept by the broker are not shown as current before a live one.
- "Test the connection": what each board sends, without publishing anything.
