/**
 * Turtle Graphics Configuration
 * 
 * This file registers all Turtle statement plugins with the compiler.
 * Import this file to enable Turtle graphics support.
 */

// Import all Turtle command plugins
import { ForwardCommandPlugin } from './forward.js';
import { BackwardCommandPlugin } from './backward.js';
import { RightCommandPlugin } from './right.js';
import { LeftCommandPlugin } from './left.js';
import { PenUpCommandPlugin } from './penup.js';
import { PenDownCommandPlugin } from './pendown.js';
import { PenColorCommandPlugin } from './pencolor.js';
import { HomeCommandPlugin } from './home.js';
import { RepeatCommandPlugin } from './repeat.js';
import { Parser } from '../../parser/parser.js';
import { ExtensionLoader, type Extension } from '../../core/extension-loader/extension-loader.js';
import type { LLVMIRType } from '../../llvm-adapter/llvm-ir-ast.js';


/**
 * All Turtle command plugins in registration order.
 */
export const TurtleExtension: Extension<LLVMIRType> =
{
    metadata: { name: 'turtle', version: '1.0.0', description: 'Toy turtle graphics statements' },
    plugins:
        [
            // Movement
            new ForwardCommandPlugin(),
            new BackwardCommandPlugin(),
            new RightCommandPlugin(),
            new LeftCommandPlugin(),

            // Pen control
            new PenUpCommandPlugin(),
            new PenDownCommandPlugin(),
            new PenColorCommandPlugin(),

            // Position
            new HomeCommandPlugin(),

            // Control flow
            new RepeatCommandPlugin(),
        ]
};

/**
 * Turtle runtime function declarations for LLVM IR.
 * Include these in your module for the turtle commands to link.
 */
export const TurtleRuntimeDeclarations = `
; Turtle Graphics Runtime Functions
declare void @turtle_forward(double)
declare void @turtle_backward(double)
declare void @turtle_right(double)
declare void @turtle_left(double)
declare void @turtle_penup()
declare void @turtle_pendown()
declare void @turtle_pencolor(i32)
declare void @turtle_home()
`;
