import Fastify from 'fastify';
import cors from '@fastify/cors';
import { z } from 'zod';
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';

// Load environment variables
dotenv.config({ path: path.join(process.cwd(), '..', '..', 'config.env') });

// Gemini configuration from environment variables
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-1.5-flash';
const GEMINI_BASE_URL = process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com';

// MCP configuration from environment variables
const MCP_ENABLED = process.env.MCP_ENABLED === 'true';
const MCP_SKIP_PROBLEMATIC_SITES = process.env.MCP_SKIP_PROBLEMATIC_SITES === 'true';

if (!GEMINI_API_KEY) {
  throw new Error('GEMINI_API_KEY environment variable is required');
}

// Create results directory if it doesn't exist
const resultsDir = path.join(process.cwd(), 'results');
if (!fs.existsSync(resultsDir)) {
  fs.mkdirSync(resultsDir, { recursive: true });
}

// Create MCP results directory if it doesn't exist
const mcpResultsDir = path.join(process.cwd(), 'result-mcp');
if (!fs.existsSync(mcpResultsDir)) {
  fs.mkdirSync(mcpResultsDir, { recursive: true });
}

// Helper function to save JSON files with timestamp
function saveToResultsFolder(data: any, prefix: string): string {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `${prefix}_${timestamp}.json`;
  const filepath = path.join(resultsDir, filename);
  
  fs.writeFileSync(filepath, JSON.stringify(data, null, 2));
  console.log(`💾 Saved ${prefix} to: ${filepath}`);
  
  return filename;
}

// Helper function to save MCP results to separate folder
function saveToMCPResultsFolder(data: any, prefix: string): string {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `${prefix}_${timestamp}.json`;
  const filepath = path.join(mcpResultsDir, filename);
  
  fs.writeFileSync(filepath, JSON.stringify(data, null, 2));
  console.log(`🔍 Saved MCP ${prefix} to: ${filepath}`);
  
  return filename;
}

// Compilation schema
const CompilationRequestSchema = z.object({
  scenario: z.object({
    id: z.string(),
    name: z.string(),
    steps: z.array(z.object({
      action: z.string(),
      target: z.string(),
      data: z.any().optional(),
      description: z.string()
    }))
  }),
  options: z.object({
    emitPageObjects: z.boolean().default(true),
    selectorStrategy: z.enum(['role-first', 'css']).default('role-first'),
    fileName: z.string().default('generated_test.spec.ts'),
    suiteId: z.string().default('suite_generated'),
    runId: z.string().optional()
  })
});

// Initialize Gemini service
let geminiService: any; // Changed to any as we are not using compiler-core directly

// Valid actions for test scenarios
const ALLOWED_ACTIONS = ['goto', 'fill', 'click', 'expect'];

// Validate scenario actions
function validateScenarioActions(scenarios: any): boolean {
  if (!scenarios.scenarios && !Array.isArray(scenarios)) {
    return false;
  }
  
  const scenarioArray = scenarios.scenarios || scenarios;
  
  for (const scenario of scenarioArray) {
    if (!scenario.steps || !Array.isArray(scenario.steps)) {
      return false;
    }
    
    for (const step of scenario.steps) {
      if (!ALLOWED_ACTIONS.includes(step.action)) {
        console.log(`❌ Invalid action found: ${step.action}. Allowed actions: ${ALLOWED_ACTIONS.join(', ')}`);
        return false;
      }
    }
  }
  
  return true;
}

// Generate Playwright test code
function generatePlaywrightTest(scenario: any, options: any): string {
  const testName = scenario.name.replace(/[^a-zA-Z0-9\s]/g, '').replace(/\s+/g, ' ');
  
  let testCode = `import { test, expect } from '@playwright/test';\n\n`;
  testCode += `test('${testName}', async ({ page }) => {\n`;
  
  scenario.steps.forEach((step: any, index: number) => {
    const indent = '  ';
    
    switch (step.action) {
      case 'goto':
        testCode += `${indent}// Navigate to the page\n`;
        testCode += `${indent}await page.goto('${step.target}');\n`;
        break;
      case 'fill':
        testCode += `${indent}// Fill input field\n`;
        if (options.selectorStrategy === 'role-first' && step.target.startsWith('role=')) {
          const roleMatch = step.target.match(/role=([^[\]]+)(?:\[([^\]]+)\])?/);
          if (roleMatch) {
            const role = roleMatch[1];
            const name = roleMatch[2] ? roleMatch[2].replace(/name=['"]([^'"]+)['"]/, '$1') : undefined;
            if (name) {
              testCode += `${indent}await page.getByRole('${role}', { name: '${name}' }).fill('${step.data || ''}');\n`;
            } else {
              testCode += `${indent}await page.getByRole('${role}').fill('${step.data || ''}');\n`;
            }
          } else {
            testCode += `${indent}await page.locator('${step.target}').fill('${step.data || ''}');\n`;
          }
        } else {
          testCode += `${indent}await page.locator('${step.target}').fill('${step.data || ''}');\n`;
        }
        break;
      case 'click':
        testCode += `${indent}// Click on element\n`;
        if (options.selectorStrategy === 'role-first' && step.target.startsWith('role=')) {
          const roleMatch = step.target.match(/role=([^[\]]+)(?:\[([^\]]+)\])?/);
          if (roleMatch) {
            const role = roleMatch[1];
            const name = roleMatch[2] ? roleMatch[2].replace(/name=['"]([^'"]+)['"]/, '$1') : undefined;
            if (name) {
              testCode += `${indent}await page.getByRole('${role}', { name: '${name}' }).click();\n`;
            } else {
              testCode += `${indent}await page.getByRole('${role}').click();\n`;
            }
          } else if (step.target.startsWith('text=')) {
            const text = step.target.replace('text=', '');
            testCode += `${indent}await page.getByText('${text}').click();\n`;
          } else {
            testCode += `${indent}await page.locator('${step.target}').click();\n`;
          }
        } else if (step.target.startsWith('text=')) {
          const text = step.target.replace('text=', '');
          testCode += `${indent}await page.getByText('${text}').click();\n`;
        } else {
          testCode += `${indent}await page.locator('${step.target}').click();\n`;
        }
        break;
      case 'expect':
        testCode += `${indent}// Verify element\n`;
        if (step.data && step.data.includes('visible')) {
          testCode += `${indent}await expect(page.locator('${step.target}')).toBeVisible();\n`;
        } else if (step.data && step.data.includes('text')) {
          const textMatch = step.data.match(/contains '([^']+)'/);
          if (textMatch) {
            testCode += `${indent}await expect(page.locator('${step.target}')).toContainText('${textMatch[1]}');\n`;
          } else {
            testCode += `${indent}await expect(page.locator('${step.target}')).toBeVisible();\n`;
          }
        } else {
          testCode += `${indent}await expect(page.locator('${step.target}')).toBeVisible();\n`;
        }
        break;
      default:
        testCode += `${indent}// Unknown action: ${step.action}\n`;
        testCode += `${indent}// ${step.description}\n`;
    }
    
    if (index < scenario.steps.length - 1) {
      testCode += '\n';
    }
  });
  
  testCode += `});\n`;
  return testCode;
}

// Generate page objects
function generatePageObjects(scenario: any): string[] {
  const pageObjects: string[] = [];
  
  // Extract unique page names from steps
  const pageNames = new Set<string>();
  scenario.steps.forEach((step: any) => {
    if (step.action === 'goto') {
      const url = step.target;
      if (url.includes('amazon')) pageNames.add('Amazon');
      else if (url.includes('shop')) pageNames.add('Shop');
      else if (url.includes('login')) pageNames.add('Login');
      else pageNames.add('Main');
    }
  });
  
  pageNames.forEach(pageName => {
    pageObjects.push(`pages/${pageName}Page.ts`);
  });
  
  return pageObjects;
}

// Generate test scenarios using Gemini
async function generateTestScenarios(input: any): Promise<any> {
  try {
    // Generate scenarios using Gemini API
    const geminiResponse = await geminiService.generateTestScenarios(
      input.objective,
      input.url,
      input.credentials
    );
    
    // Parse the Gemini response
    const parsedResponse = await geminiService.parseGeminiResponse(geminiResponse);
    
    if (!parsedResponse.scenarios || !Array.isArray(parsedResponse.scenarios)) {
      throw new Error('Invalid response format from Gemini API');
    }
    
    // Convert Gemini response to TestScenario format
    const scenarios = parsedResponse.scenarios.map((scenario: any, index: number) => ({
      id: scenario.id || `scn_${index + 1}`,
      name: scenario.name || `Generated Scenario ${index + 1}`,
      steps: scenario.steps.map((step: any, stepIndex: number) => ({
        action: step.action || 'click',
        target: step.target || '#body',
        data: step.data,
        description: step.description || `Step ${stepIndex + 1}`
      })),
      tags: scenario.tags || ['generated']
    }));
    
    // Return scenarios as-is, no minimum requirement
    return scenarios;
    
  } catch (error) {
    console.error('Error generating scenarios with Gemini API:', error);
    
    // Return empty array if Gemini fails - no fallback
    return [];
  }
}

// MCP Validation Service
class MCPValidationService {
  private browser: any = null;
  private page: any = null;

  async initialize() {
    try {
      // Import Playwright dynamically to avoid build issues
      const { chromium } = await import('playwright');
      this.browser = await chromium.launch({ 
        headless: true,
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
          '--disable-accelerated-2d-canvas',
          '--no-first-run',
          '--no-zygote',
          '--disable-gpu'
        ]
      });
      this.page = await this.browser.newPage();
      
      // Set realistic user agent and viewport
      await this.page.setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');
      await this.page.setViewportSize({ width: 1280, height: 720 });
      
      console.log('🔍 MCP Validation Service initialized');
    } catch (error) {
      console.error('❌ Failed to initialize MCP Validation Service:', error);
      throw error;
    }
  }

  async validateAndUpdateSelectors(scenarios: any): Promise<any> {
    if (!this.page) {
      await this.initialize();
    }

    const validatedScenarios = [];
    
    for (const scenario of scenarios.scenarios || scenarios) {
      console.log(`🔍 Validating scenario: ${scenario.name}`);
      const validatedSteps = [];
      
      for (const step of scenario.steps) {
        try {
          const validatedStep = await this.validateStep(step);
          validatedSteps.push(validatedStep);
        } catch (error) {
          console.error(`❌ Failed to validate step: ${step.description}`, error);
          // Keep original step if validation fails
          validatedSteps.push(step);
        }
      }
      
      validatedScenarios.push({
        ...scenario,
        steps: validatedSteps
      });
    }
    
    return { scenarios: validatedScenarios };
  }

  private async validateStep(step: any): Promise<any> {
    switch (step.action) {
      case 'goto':
        return await this.validateGotoStep(step);
      case 'fill':
        return await this.validateFillStep(step);
      case 'click':
        return await this.validateClickStep(step);
      case 'expect':
        return await this.validateExpectStep(step);
      default:
        return step;
    }
  }

  private async validateGotoStep(step: any): Promise<any> {
    try {
      // Add timeout and better error handling
      await this.page.goto(step.target, { 
        waitUntil: 'domcontentloaded',
        timeout: 30000 
      });
      
      // Wait a bit for the page to fully load
      await this.page.waitForTimeout(2000);
      
      console.log(`✅ Goto step validated: ${step.target}`);
      return step;
    } catch (error) {
      console.error(`❌ Goto step failed: ${step.target}`, error);
      return step;
    }
  }

  private async validateFillStep(step: any): Promise<any> {
    try {
      // Wait for the page to be ready
      await this.page.waitForLoadState('domcontentloaded');
      
      // Try to find the element with the current selector
      let element = await this.page.locator(step.target).first();
      
      // Wait for element to be visible with shorter timeout
      try {
        await element.waitFor({ state: 'visible', timeout: 10000 });
      } catch (timeoutError) {
        console.log(`⏰ Element not immediately visible: ${step.target}, trying alternatives...`);
        
        // If not found, try alternative selectors
        const alternativeSelectors = await this.findAlternativeSelectors(step.target, 'input');
        if (alternativeSelectors.length > 0) {
          step.target = alternativeSelectors[0];
          element = await this.page.locator(step.target).first();
          console.log(`🔄 Updated fill selector to: ${step.target}`);
        }
      }
      
      // Test if we can actually fill the element
      await element.fill(step.data || 'test');
      console.log(`✅ Fill step validated: ${step.target}`);
      return step;
    } catch (error) {
      console.error(`❌ Fill step failed: ${step.target}`, error);
      // Try to find a working selector
      const workingSelector = await this.findWorkingSelector(step.target, 'input');
      if (workingSelector) {
        step.target = workingSelector;
        console.log(`🔄 Found working fill selector: ${workingSelector}`);
      }
      return step;
    }
  }

  private async validateClickStep(step: any): Promise<any> {
    try {
      // Wait for the page to be ready
      await this.page.waitForLoadState('domcontentloaded');
      
      // Try to find the element with the current selector
      let element = await this.page.locator(step.target).first();
      
      // Wait for element to be visible with shorter timeout
      try {
        await element.waitFor({ state: 'visible', timeout: 10000 });
      } catch (timeoutError) {
        console.log(`⏰ Element not immediately visible: ${step.target}, trying alternatives...`);
        
        // If not found, try alternative selectors
        const alternativeSelectors = await this.findAlternativeSelectors(step.target, 'button,link,div');
        if (alternativeSelectors.length > 0) {
          step.target = alternativeSelectors[0];
          element = await this.page.locator(step.target).first();
          console.log(`🔄 Updated click selector to: ${step.target}`);
        }
      }
      
      // Test if we can actually click the element
      await element.click();
      console.log(`✅ Click step validated: ${step.target}`);
      return step;
    } catch (error) {
      console.error(`❌ Click step failed: ${step.target}`, error);
      // Try to find a working selector
      const workingSelector = await this.findWorkingSelector(step.target, 'button,link,div');
      if (workingSelector) {
        step.target = workingSelector;
        console.log(`🔄 Found working click selector: ${workingSelector}`);
      }
      return step;
    }
  }

  private async validateExpectStep(step: any): Promise<any> {
    try {
      // Wait for the page to be ready
      await this.page.waitForLoadState('domcontentloaded');
      
      // Try to find the element with the current selector
      let element = await this.page.locator(step.target).first();
      
      // Wait for element to be visible with shorter timeout
      try {
        await element.waitFor({ state: 'visible', timeout: 10000 });
      } catch (timeoutError) {
        console.log(`⏰ Element not immediately visible: ${step.target}, trying alternatives...`);
        
        // If not found, try alternative selectors
        const alternativeSelectors = await this.findAlternativeSelectors(step.target, '*');
        if (alternativeSelectors.length > 0) {
          step.target = alternativeSelectors[0];
          element = await this.page.locator(step.target).first();
          console.log(`🔄 Updated expect selector to: ${step.target}`);
        }
      }
      
      // Test if the element exists
      await element.waitFor({ timeout: 5000 });
      console.log(`✅ Expect step validated: ${step.target}`);
      return step;
    } catch (error) {
      console.error(`❌ Expect step failed: ${step.target}`, error);
      // Try to find a working selector
      const workingSelector = await this.findWorkingSelector(step.target, '*');
      if (workingSelector) {
        step.target = workingSelector;
        console.log(`🔄 Found working expect selector: ${workingSelector}`);
      }
      return step;
    }
  }

  private async findAlternativeSelectors(originalSelector: string, elementType: string): Promise<string[]> {
    try {
      // Try different selector strategies
      const alternatives = [];
      
      // Try by text content (more specific)
      try {
        const elementsByText = await this.page.locator(`${elementType}:has-text("${originalSelector}")`).all();
        if (elementsByText.length > 0) {
          alternatives.push(`${elementType}:has-text("${originalSelector}")`);
        }
      } catch (error) {
        // Ignore errors for invalid selectors
      }
      
      // Try by partial text
      try {
        const partialText = originalSelector.replace(/[^a-zA-Z0-9]/g, ' ').trim().split(' ')[0];
        if (partialText.length > 2) {
          const elementsByPartialText = await this.page.locator(`${elementType}:has-text("${partialText}")`).all();
          if (elementsByPartialText.length > 0) {
            alternatives.push(`${elementType}:has-text("${partialText}")`);
          }
        }
      } catch (error) {
        // Ignore errors for invalid selectors
      }
      
      // Try by role
      if (elementType.includes('button')) {
        alternatives.push('button');
      } else if (elementType.includes('input')) {
        alternatives.push('input');
      }
      
      // Try generic visible elements
      alternatives.push(`${elementType}:visible`);
      
      return alternatives;
    } catch (error) {
      console.error('Error finding alternative selectors:', error);
      return [];
    }
  }

  private async findWorkingSelector(originalSelector: string, elementType: string): Promise<string | null> {
    try {
      // Try common selector patterns
      const commonSelectors = [
        `[data-testid*="${originalSelector}"]`,
        `[id*="${originalSelector}"]`,
        `[class*="${originalSelector}"]`,
        `[name*="${originalSelector}"]`,
        `${elementType}:visible`
      ];
      
      for (const selector of commonSelectors) {
        try {
          const element = await this.page.locator(selector).first();
          if (await element.count() > 0) {
            return selector;
          }
        } catch (error) {
          continue;
        }
      }
      
      return null;
    } catch (error) {
      console.error('Error finding working selector:', error);
      return null;
    }
  }

  async cleanup() {
    if (this.browser) {
      await this.browser.close();
      this.browser = null;
      this.page = null;
      console.log('🔍 MCP Validation Service cleaned up');
    }
  }
}

// Initialize MCP Validation Service
let mcpValidationService: MCPValidationService | null = null;

// Function to detect problematic sites that should skip MCP validation
function shouldSkipMCPValidation(url: string): boolean {
  if (!MCP_SKIP_PROBLEMATIC_SITES) {
    return false;
  }
  
  const problematicPatterns = [
    /auth\./i,           // Authentication sites
    /login/i,            // Login pages
    /secure/i,           // Secure/private sites
    /admin/i,            // Admin panels
    /dashboard/i,        // Dashboards
    /\.gov/i,            // Government sites
    /\.edu/i,            // Educational sites
    /banking/i,          // Banking sites
    /financial/i,        // Financial services
    /healthcare/i        // Healthcare sites
  ];
  
  return problematicPatterns.some(pattern => pattern.test(url));
}

// Start server
const start = async () => {
  try {
    // Initialize Gemini service
    geminiService = {
      generateTestScenarios: async (objective: string, url: string, credentials: any) => {
        console.log('Simulating Gemini API call for generateTestScenarios');
        console.log('Objective:', objective);
        console.log('URL:', url);
        console.log('Credentials:', credentials);

        // Simulate a response from the Gemini API
        const mockResponse = {
          candidates: [{
            content: {
              parts: [{
                text: `{
  "scenarios": [
    {
      "id": "scenario_1",
      "name": "Scenario name",
      "description": "Detailed description",
      "steps": [
        {
          "action": "navigate",
          "target": "https://example.com",
          "data": null,
          "description": "Navigate to the website"
        },
        {
          "action": "click",
          "target": "button[data-testid='login']",
          "data": null,
          "description": "Click on login button"
        }
      ]
    }
  ]
}`
              }]
            }
          }]
        };
        return mockResponse;
      },
      parseGeminiResponse: async (response: any) => {
        console.log('Simulating Gemini response parsing');
        return {
          scenarios: [
            {
              id: 'scn_1',
              name: 'Scenario name',
              steps: [
                { action: 'navigate', target: 'https://example.com', data: null, description: 'Navigate to the website' },
                { action: 'click', target: 'button[data-testid="login"]', data: null, description: 'Click on login button' }
              ],
              tags: ['generated']
            }
          ]
        };
      }
    };
    
    const fastify = Fastify({
      logger: true
    });

    // Register CORS
    await fastify.register(cors, {
      origin: true
    });

    // Health check endpoint
    fastify.get('/health', async (request, reply) => {
      return { status: 'ok', timestamp: new Date().toISOString() };
    });

    // List results files endpoint
    fastify.get('/api/v1/results', async (request, reply) => {
      try {
        const files = fs.readdirSync(resultsDir)
          .filter(file => file.endsWith('.json'))
          .map(file => {
            const filepath = path.join(resultsDir, file);
            const stats = fs.statSync(filepath);
            return {
              filename: file,
              size: stats.size,
              created: stats.birthtime,
              modified: stats.mtime
            };
          })
          .sort((a, b) => b.modified.getTime() - a.modified.getTime());
        
        return {
          resultsDir,
          totalFiles: files.length,
          files
        };
      } catch (error) {
        fastify.log.error(error);
        return reply.status(500).send({ 
          error: 'Failed to list results',
          message: error instanceof Error ? error.message : 'Unknown error'
        });
      }
    });

    // List MCP results files endpoint
    fastify.get('/api/v1/results-mcp', async (request, reply) => {
      try {
        const files = fs.readdirSync(mcpResultsDir)
          .filter(file => file.endsWith('.json'))
          .map(file => {
            const filepath = path.join(mcpResultsDir, file);
            const stats = fs.statSync(filepath);
            return {
              filename: file,
              size: stats.size,
              created: stats.birthtime,
              modified: stats.mtime
            };
          })
          .sort((a, b) => b.modified.getTime() - a.modified.getTime());
        
        return {
          mcpResultsDir,
          totalFiles: files.length,
          files
        };
      } catch (error) {
        fastify.log.error(error);
        return reply.status(500).send({ 
          error: 'Failed to list MCP results',
          message: error instanceof Error ? error.message : 'Unknown error'
        });
      }
    });

    // Generate scenarios endpoint
    fastify.post('/api/v1/generate', async (request, reply) => {
      try {
        const startTime = Date.now();
        const body = request.body as any;
        console.log('📝 Generate request received:', body);

        // Call Gemini API
        const response = await fetch(`${GEMINI_BASE_URL}/v1beta/models/${GEMINI_MODEL}:generateContent`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': GEMINI_API_KEY,
          },
          body: JSON.stringify({
            contents: [{
              parts: [{
                text: `Generate test scenarios for the following test objective: ${body.objective || body.testObjective}
            
Target URL: ${body.url || body.targetUrl}
Username: ${body.credentials?.username || body.username || 'N/A'}
Password: ${body.credentials?.password || body.password || 'N/A'}

IMPORTANT: Use ONLY these 4 actions in your scenarios:
- "goto": Navigate to a URL
- "fill": Fill in form fields with data
- "click": Click on elements
- "expect": Verify/assert that something is present or correct

Please generate 2-3 realistic test scenarios in the following JSON format:
{
  "scenarios": [
    {
      "id": "scenario_1",
      "name": "Scenario name",
      "description": "Detailed description",
      "steps": [
        {
          "action": "goto",
          "target": "https://example.com",
          "data": null,
          "description": "Navigate to the website"
        },
        {
          "action": "fill",
          "target": "input[name='username']",
          "data": "testuser",
          "description": "Enter username in the username field"
        },
        {
          "action": "click",
          "target": "button[type='submit']",
          "data": null,
          "description": "Click on the submit button"
        },
        {
          "action": "expect",
          "target": ".welcome-message",
          "data": null,
          "description": "Verify that welcome message is displayed"
        }
      ]
    }
  ]
}

Make sure the scenarios are realistic and cover different aspects of the functionality. Use ONLY the 4 specified actions.`
              }]
            }]
          })
        });

        if (!response.ok) {
          throw new Error(`Gemini API error: ${response.status} ${response.statusText}`);
        }

        const result = await response.json();
        console.log('🤖 Gemini API response received');
        console.log('📄 Full Gemini response:', JSON.stringify(result, null, 2));

        let scenarios;
        try {
          // Try to parse the response
          const content = result.candidates?.[0]?.content?.parts?.[0]?.text;
          console.log('📝 Extracted content:', content);
          
          if (content) {
            // Extract JSON from the response text
            const jsonMatch = content.match(/\{[\s\S]*\}/);
            if (jsonMatch) {
              scenarios = JSON.parse(jsonMatch[0]);
              console.log('✅ Successfully parsed Gemini response');
              console.log('🎯 Parsed scenarios:', JSON.stringify(scenarios, null, 2));
            } else {
              console.log('❌ No JSON found in content');
              throw new Error('No JSON found in response');
            }
          } else {
            console.log('❌ No content in Gemini response');
            throw new Error('Invalid response structure');
          }
        } catch (parseError) {
          console.log('❌ Failed to parse JSON response from Gemini:', parseError);
          // Instead of throwing, return empty scenarios with error info
          scenarios = { scenarios: [] };
        }

        // Validate that only allowed actions are used
        if (!validateScenarioActions(scenarios)) {
          console.log('❌ Generated scenarios contain invalid actions');
          throw new Error('Generated scenarios contain invalid actions. Only goto, fill, click, and expect are allowed.');
        }

        // Check if we should skip MCP validation for this site
        const targetUrl = body.url || body.targetUrl || '';
        const skipMCP = shouldSkipMCPValidation(targetUrl);
        
        // Debug logging for MCP configuration
        console.log(`🔧 MCP Configuration: MCP_ENABLED=${MCP_ENABLED}, MCP_SKIP_PROBLEMATIC_SITES=${MCP_SKIP_PROBLEMATIC_SITES}`);
        console.log(`🔧 Target URL: ${targetUrl}, Skip MCP: ${skipMCP}`);
        console.log(`🔧 Environment check: process.env.MCP_ENABLED=${process.env.MCP_ENABLED}, process.env.MCP_SKIP_PROBLEMATIC_SITES=${process.env.MCP_SKIP_PROBLEMATIC_SITES}`);
        
        // Initialize variables for MCP validation
        let validatedScenarios = scenarios;
        let mcpValidationSuccessful = false;
        let mcpValidationTime = 0;
        
        if (skipMCP) {
          console.log(`⚠️ Skipping MCP validation for problematic site: ${targetUrl}`);
          mcpValidationSuccessful = false;
          validatedScenarios = scenarios;
        } else if (MCP_ENABLED) {
          // Initialize MCP Validation Service if not already done
          if (!mcpValidationService) {
            try {
              mcpValidationService = new MCPValidationService();
              await mcpValidationService.initialize();
            } catch (error) {
              console.error('❌ Failed to initialize MCP Validation Service:', error);
              mcpValidationService = null;
            }
          }

          // Perform MCP validation if service is available
          if (mcpValidationService) {
            try {
              console.log('🔍 Starting MCP validation...');
              const mcpStartTime = Date.now();
              validatedScenarios = await mcpValidationService.validateAndUpdateSelectors(scenarios);
              mcpValidationTime = Date.now() - mcpStartTime;
              mcpValidationSuccessful = true;
              console.log(`✅ MCP validation completed in ${mcpValidationTime}ms`);
            } catch (error) {
              console.error('❌ MCP validation failed:', error);
              mcpValidationSuccessful = false;
              // Keep original scenarios if validation fails
              validatedScenarios = scenarios;
              
              // Try to clean up and reinitialize the service for next time
              try {
                await mcpValidationService.cleanup();
                mcpValidationService = null;
              } catch (cleanupError) {
                console.error('❌ Failed to cleanup MCP service:', cleanupError);
              }
            }
          } else {
            console.log('⚠️ MCP Validation Service not available, using original scenarios');
            mcpValidationSuccessful = false;
            validatedScenarios = scenarios;
          }
        } else {
          console.log('⚠️ MCP validation is disabled, using original scenarios');
          mcpValidationSuccessful = false;
          validatedScenarios = scenarios;
        }

        // Save the original generated scenarios to results folder
        const savedFilename = saveToResultsFolder(scenarios, 'gemini_scenarios');
        
        // Save the validated scenarios to MCP results folder
        const mcpSavedFilename = saveToMCPResultsFolder(validatedScenarios, 'gemini_scenarios_validated');
        
        // Structure response to match UI expectations
        const responseWithMetadata = {
          runId: `run_${Date.now()}_mcp`,
          outputs: validatedScenarios.scenarios || validatedScenarios, // Use validated scenarios
          metadata: {
            generatedAt: new Date().toISOString(),
            model: GEMINI_MODEL,
            totalTime: Date.now() - startTime,
            mcpValidationTime: mcpValidationTime,
            source: 'gemini_generated',
            mcpValidationSuccessful: mcpValidationSuccessful,
            stage: mcpValidationSuccessful ? 'mcp_validation_complete' : 'generation_complete',
            savedToFile: savedFilename,
            mcpSavedToFile: mcpSavedFilename,
            originalSelectors: scenarios.scenarios || scenarios,
            validatedSelectors: validatedScenarios.scenarios || validatedScenarios
          }
        };

        return responseWithMetadata;
      } catch (error) {
        console.error('❌ Error in generate endpoint:', error);
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        reply.status(500).send({ error: 'Failed to generate scenarios', details: errorMessage });
      }
    });

    // Compile to Playwright endpoint (from SL2)
    fastify.post('/api/v1/compile', async (request, reply) => {
      try {
        const validatedRequest = CompilationRequestSchema.parse(request.body);
        
        // Simple Playwright test generation
        const runId = validatedRequest.options.runId || `run_${Date.now()}`;
        const testFileName = validatedRequest.options.fileName;
        
        // Generate Playwright test code
        const testCode = generatePlaywrightTest(validatedRequest.scenario, validatedRequest.options);
        
        // Generate page objects if requested
        const pageObjects = validatedRequest.options.emitPageObjects ? 
          generatePageObjects(validatedRequest.scenario) : [];
        
        const result = {
          runId,
          ir: {
            suiteId: validatedRequest.options.suiteId,
            cases: [{
              id: `case_${validatedRequest.scenario.id}`,
              name: validatedRequest.scenario.name,
              steps: validatedRequest.scenario.steps.map(step => ({
                type: step.action,
                url: step.action === 'goto' ? step.target : undefined,
                selector: step.action !== 'goto' ? step.target : undefined,
                value: step.data
              }))
            }]
          },
          artifacts: {
            testFileName,
            pageObjects,
            ts: testCode
          }
        };
        
        // Save the compilation result to results folder
        const savedFilename = saveToResultsFolder(result, 'playwright_compilation');
        
        // Also save to MCP results folder
        const mcpSavedFilename = saveToMCPResultsFolder(result, 'playwright_compilation');
        
        // Add metadata about the saved file
        const resultWithMetadata = {
          ...result,
          metadata: {
            savedToFile: savedFilename,
            mcpSavedToFile: mcpSavedFilename,
            timestamp: new Date().toISOString(),
            source: 'playwright-compilation'
          }
        };
        
        return resultWithMetadata;
      } catch (error) {
        fastify.log.error(error);
        if (error instanceof z.ZodError) {
          return reply.status(400).send({ 
            error: 'Validation error',
            details: error.errors
          });
        }
        return reply.status(500).send({ 
          error: 'Failed to compile scenario',
          message: error instanceof Error ? error.message : 'Unknown error'
        });
      }
    });

    await fastify.listen({ port: 3002, host: '0.0.0.0' });
    console.log('🚀 Combined API server running on http://localhost:3002');
    console.log('📝 Generate scenarios: POST /api/v1/generate');
    console.log('⚡ Compile to Playwright: POST /api/v1/compile');
    console.log('📁 List results: GET /api/v1/results');
    console.log('🔍 List MCP results: GET /api/v1/results-mcp');
    
    // Graceful shutdown handling
    process.on('SIGINT', async () => {
      console.log('\n🛑 Shutting down server gracefully...');
      if (mcpValidationService) {
        await mcpValidationService.cleanup();
      }
      process.exit(0);
    });
    
    process.on('SIGTERM', async () => {
      console.log('\n🛑 Shutting down server gracefully...');
      if (mcpValidationService) {
        await mcpValidationService.cleanup();
      }
      process.exit(0);
    });
  } catch (err) {
    console.error('Failed to start server:', err);
    process.exit(1);
  }
};

start();
