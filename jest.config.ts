import type { Config } from 'jest'

const config: Config = {
  displayName: 'narval-connect-react',
  preset: '../../jest.preset.js',
  testEnvironment: 'node',
  transform: {
    '^.+\\.[tj]sx?$': [
      'ts-jest',
      {
        tsconfig: '<rootDir>/tsconfig.spec.json'
      }
    ]
  },
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx'],
  testMatch: ['<rootDir>/src/**/__test__/unit/**/*.spec.ts'],
  coverageDirectory: '../../coverage/frontend/narval-connect-react'
}

export default config
