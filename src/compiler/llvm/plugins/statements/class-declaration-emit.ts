import { inlineAttribute } from '../../inline-check.js';
import { emitDestructor, emitLibraryDestruction, enterParameterDrops, leaveParameterDrops } from '../ownership/drops.js';
import { arrayClassName } from '../../../runtime-classes.js';
import { LLVMEmitPlugin, type CompilerResult } from '../../emit-plugin.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import type { BlockStatement, ClassDeclaration, Statement } from '../../../../parser/statements/index.js';
import { isValue, llvmVoidType, type LLVMIRFunction, type LLVMIRModule, type LLVMIRType, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import type { PipelineContext } from '../../../../pipeline/types.js';
import type { NativeType } from '../../../semantic/plugins/type-inference/_types.js';
import type { LLVMTypeInferenceContext } from '../../emit-plugin.js';
import { coerceNumeric } from '../../numeric-coerce.js';
import { zeroValue } from '../erasure.js';
import { assignedNames, declareParameter } from './parameters.js';
import { emitCapturedClass } from './captured-class.js';
import { emitPlainClassSupport, ensureJSObjectRuntime, jsObjectStruct } from './plain-class.js';
import { ensureArrayType } from '../parser/array-emit.js';
import { emitVtableInit, semanticClass } from './vtable.js';
import { lowerSemanticType } from '../type-inference/inferred-type.js';
import { isPointer } from '../../../../llvm-adapter/llvm-ir-ast.js';

function getParameterNativeType(
    context: LLVMCodeGenContext,
    declaration: LocatedASTNode,
    name: string
): NativeType<LLVMIRType> | undefined
{
    const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
    const type = typeContext?.scopeMap.get(declaration)?.variables.get(name)?.type;
    return type?.kind === 'native' ? type : undefined;
}

/** marks the functions and globals defined here whose name starts with `prefix` as `linkonce_odr` */
function shareDefinitions(module: LLVMIRModule, prefix: string): void
{
    for (const func of module.functions)
        if (func.name.startsWith(prefix) && func.blocks.length && func.linkage !== 'internal')
            func.linkage = 'linkonce_odr';
    for (const global of module.globals)
        if (global.name.startsWith(prefix) && !global.external && !global.linkage)
            global.linkage = 'linkonce_odr';
}

/**
 * A static and an instance method sharing a name need two symbols: `Class.name$static` for a plain class,
 * `Class.name$instance` for a native one (its static methods are called by name from the runtime).
 */
function clashSuffix(classDecl: ClassDeclaration<any>, method: ClassDeclaration<any>['methods'][number]): string
{
    if (!classDecl.methods.some(other => !!other.static !== !!method.static && other.name === method.name))
        return '';
    if (classDecl.modifiers?.isNative)
        return method.static ? '' : '$instance';
    return method.static ? '$static' : '';
}

export class ClassDeclarationEmitPlugin
    extends LLVMEmitPlugin<Located & ClassDeclaration<LLVMIRType>>
{

    can_emit(expression: LocatedASTNode, context: PipelineContext<any>): expression is Located & ClassDeclaration<LLVMIRType>
    {
        return context.currentPhase == 'emit' && 'statementKind' in expression && expression.statementKind === 'class-declaration';
    }

    emit(classDecl: Located & ClassDeclaration<LLVMIRType>, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
    {
        if ((classDecl as { capturing?: boolean }).capturing)
        {
            const captured = semanticClass(context, classDecl.name);
            return captured ? emitCapturedClass(classDecl, captured, context, walker) : context.reportRecoverableError(`Unknown class '${classDecl.name}'`, classDecl.loc);
        }
        const isExported = classDecl.modifiers.visibility === 'public';

        const contextWithTypeState = context as LLVMCodeGenContext &
        {
            __opaqueClassTypes?: Set<string>;
        };
        const opaqueClassTypes = contextWithTypeState.__opaqueClassTypes ?? new Set<string>();
        contextWithTypeState.__opaqueClassTypes = opaqueClassTypes;

        const referencedClassNames = new Set<string>();
        // plain class: an ECMAScript object (JSObject + prototype chain), no struct layout of its own
        const plain = !classDecl.modifiers?.isNative;
        const instanceProperties = plain ? [] : classDecl.properties.filter(prop => !prop.static);
        if (plain)
            ensureJSObjectRuntime(context);
        for (const prop of instanceProperties)
        {
            const propType = prop.type!;
            if (propType.kind !== 'native')
                throw new Error(`Expected native type for property ${prop.name}, got ${propType.kind}`);
            if (propType.native.kind == 'ptr' && propType.native.to.kind === 'struct')
            {
                const classMatch = String(propType.native.to.name).match(/^%?class\.([A-Za-z_$][A-Za-z0-9_$]*)$/);
                if (classMatch?.[1] && classMatch[1] !== classDecl.name)
                {
                    referencedClassNames.add(classMatch[1]);
                }
            }
        }

        for (const referencedClass of referencedClassNames)
        {
            if (referencedClass === arrayClassName())
            {
                ensureArrayType(context);
                continue;
            }
            let importedStruct: LLVMIRModule['globals'][number] | undefined = undefined;
            let importedIR: LLVMIRModule | undefined = undefined;
            const knownModules = context.options.compiledModules;
            if (knownModules)
                for (const knownModule of knownModules.values())
                {
                    const knownIR = knownModule.output?.ir as LLVMIRModule | undefined;
                    if (!knownIR || importedStruct)
                        continue;
                    for (const global of knownIR.globals)
                        if (!importedStruct && global.name === `class.${referencedClass}` && global.type.kind === 'struct')
                        {
                            importedStruct = global;
                            importedIR = knownIR;
                        }
                }
            if (importedStruct?.type.kind === 'struct')
            {
                if (!context.module?.globals.some(global => global.name === importedStruct.name))
                    context.module?.globals.push(importedStruct);
                const importedFields: { name: string; type: any }[] = [];
                const structFields = (importedStruct.type as unknown as { fields: Map<string, any> }).fields;
                for (const fieldName of structFields.keys())
                    importedFields.push({ name: fieldName, type: structFields.get(fieldName) });
                context.registerClassFields(referencedClass, importedFields);
                const classPrefix = `${referencedClass}.`;
                for (const importedFunction of importedIR!.functions)
                {
                    if (!importedFunction.name.startsWith(classPrefix))
                        continue;
                    let alreadyDeclared = false;
                    for (const existing of context.module!.functions)
                        if (existing.name === importedFunction.name)
                            alreadyDeclared = true;
                    if (!alreadyDeclared)
                        context.module?.functions.push({ ...importedFunction, blocks: [] });
                }
                continue;
            }

            let importedClass: (Located & ClassDeclaration<LLVMIRType>) | undefined = undefined;
            if (knownModules)
                for (const knownModule of knownModules.values())
                {
                    const knownStatements = knownModule.output?.program.statements;
                    if (importedClass || !knownStatements)
                        continue;
                    for (const written of knownStatements)
                    {
                        // (`export native class ..` holds the declaration)
                        const statement = ('statementKind' in written && written.statementKind === 'export-declaration' && (written as { declaration?: Statement }).declaration
                            ? (written as unknown as { declaration: Statement }).declaration : written) as Statement;
                        if (!importedClass && 'statementKind' in statement && statement.statementKind === 'class-declaration' && 'name' in statement && statement.name === referencedClass)
                            importedClass = statement as unknown as Located & ClassDeclaration<LLVMIRType>;
                    }
                }
            const nativeFields: [string, LLVMIRType][] = [];
            let allFieldsNative = importedClass !== undefined;
            if (importedClass)
                for (const prop of importedClass.properties)
                {
                    if (prop.static)
                        continue;
                    const propType = prop.type as { kind?: string; native?: LLVMIRType } | undefined;
                    // (a field written with a dialect type, `u32`, `RawPointer<u8>`, `boolean`: what it lowers to; a module of an import cycle
                    // that is not compiled yet still gives its native classes' layout this way)
                    const lowered = propType?.kind === 'native' ? propType : propType && context.executedPhases.llvmInferType
                        ? lowerSemanticType(propType as never, context.executedPhases.llvmInferType as LLVMTypeInferenceContext) as { kind?: string; native?: LLVMIRType } | undefined
                        : undefined;
                    if (lowered?.kind === 'native' && lowered.native && importedClass.modifiers?.isNative)
                        nativeFields.push([prop.name as string, lowered.native]);
                    else
                        allFieldsNative = false;
                }
            if (importedClass && allFieldsNative)
            {
                const globalName = `class.${referencedClass}`;
                if (!context.module?.globals.some(global => global.name === globalName))
                    context.module?.globals.push({
                        kind: 'global',
                        name: globalName,
                        type: { kind: 'struct', name: globalName, fields: new Map(nativeFields) },
                    });
                const registeredFields: { name: string; type: LLVMIRType }[] = [];
                for (const [fieldName, fieldType] of nativeFields)
                    registeredFields.push({ name: fieldName, type: fieldType });
                context.registerClassFields(referencedClass, registeredFields);
            }
            else
            {
                const opaqueDecl = `%class.${referencedClass} = type opaque`;
                if (!opaqueClassTypes.has(opaqueDecl))
                {
                context.module?.globals.push({
                    kind: 'global',
                    name: `%class.${referencedClass}`,
                    type: { kind: 'opaque' }
                });
                opaqueClassTypes.add(opaqueDecl);
                }
            }
        }

        const classStructName = `class.${classDecl.name}`;
        const llvmFieldTypes: { name: string; type: NativeType<LLVMIRType> }[] = [];
        for (const prop of instanceProperties)
            llvmFieldTypes.push({ name: prop.name as string, type: storedType(prop) });
        const llvmFieldMap = new Map<string, LLVMIRType>();
        for (const field of llvmFieldTypes)
            llvmFieldMap.set(field.name, field.type.native);
        const thisStruct = plain
            ? jsObjectStruct
            : { kind: 'struct' as const, name: classStructName, fields: llvmFieldMap };

        if (!plain)
        {
        const definition: LLVMIRModule['globals'][number] = {
            kind: 'global',
            name: classStructName,
            type: { kind: 'struct', name: classStructName, fields: llvmFieldMap },
            private: isExported
        };
        // a class declared earlier in the module (a generic clone over this one) may have declared the struct
        // already: a type is defined once, so the definition takes the place of that declaration
        const globals = context.module?.globals;
        const declared = globals?.findIndex(global => global.name === classStructName && global.type.kind === 'struct' || global.name === `%${classStructName}` && global.type.kind === 'opaque') ?? -1;
        if (declared < 0)
            globals?.push(definition);
        else
            globals!.splice(declared, 1, definition);

        for (const prop of classDecl.properties.filter(property => property.static))
        {
            const type = (prop.type as NativeType<LLVMIRType>).native;
            let initial: LLVMIRValue | undefined;
            if (prop.initializer)
            {
                const value = walker.emit(prop.initializer as unknown as LocatedASTNode, context, walker);
                if (!value?.success || !value.output || !isValue(value.output))
                    return context.reportRecoverableError(`Cannot emit initializer of static '${prop.name}'`, classDecl.loc);
                initial = coerceNumeric(value.output, type, context) ?? value.output;
                if (initial.kind !== 'const-int' && initial.kind !== 'const-float' && initial.kind !== 'const-bool' && initial.kind !== 'const-null')
                    return context.reportRecoverableError(`Initializer of static '${classDecl.name}.${prop.name}' must be a constant`, classDecl.loc);
            }
            const staticName = `${classDecl.name}.${prop.name}`;
            const earlier = context.module?.globals.findIndex(global => global.name === staticName) ?? -1;
            if (earlier >= 0)
                context.module!.globals.splice(earlier, 1);
            context.module?.globals.push({
                kind: 'global',
                name: staticName,
                type,
                value: initial ?? (isPointer(type) ? { kind: 'const-null', type } : type.kind === 'double' || type.kind === 'float' ? { kind: 'const-float', value: 0, type } : { kind: 'const-int', value: 0, type }),
            } as any);
        }

        const instanceFields: { name: string; type: LLVMIRType }[] = [];
        for (const prop of instanceProperties)
            instanceFields.push({ name: prop.name as string, type: storedType(prop).native });
        context.registerClassFields(classDecl.name, instanceFields);

        }

        for (const method of classDecl.methods)
        {
            // (typed loops: natively the elements of these inherited lists are `any`, and an `any` index reads a property by name)
            const declaredParameters: { name?: unknown }[] = method.parameters as never;
            const methodParameterTypes: any[] = [];
            const methodParameterNames: string[] = [];
            for (let at = 0; at < declaredParameters.length; at++)
            {
                const parameterName: string = String(declaredParameters[at]!.name);
                methodParameterNames.push(parameterName);
                methodParameterTypes.push(getParameterNativeType(context, method, parameterName));
            }
            if (methodParameterTypes.some(type => !type))
                return context.reportRecoverableError(`Unable to determine LLVM types for method '${method.name}' parameters`, method.loc);
            const returnType = lowerSemanticType(
                method.returnType,
                context.executedPhases.llvmInferType as LLVMTypeInferenceContext,
            );
            if (returnType?.kind !== 'native')
                return context.reportRecoverableError(`Unable to determine LLVM return type for method '${method.name}'`, method.loc);

            const methodName = `${classDecl.name}.${method.name}${clashSuffix(classDecl, method)}`;
            if (context.module?.functions.some(func => func.name === methodName))
                continue;

            context.module?.functions.push({
                kind: 'function',
                name: methodName,
                returnType: returnType.native,
                parameters: [
                    ...(!method.static
                        ? [{ name: 'this', type: { kind: 'ptr' as const, to: thisStruct } }]
                        : []),
                    ...methodParameterNames.map((name, index) => ({ name, type: methodParameterTypes[index]!.native })),
                ],
                blocks: [],
            });
        }

        if (classDecl.constructor)
        {
            if (!classDecl.constructor.body)
                return context.reportRecoverableError('Class constructor has no body', classDecl.constructor.loc);

            const constructorName = `${classDecl.name}.constructor`;
            const constructorParameters = classDecl.constructor.parameters;
            const constructorParameterTypes: NativeType<LLVMIRType>[] = [];
            for (let parameterIndex = 0; parameterIndex < constructorParameters.length; parameterIndex++)
            {
                const parameterType = getParameterNativeType(context, classDecl.constructor!, String(constructorParameters[parameterIndex]!.name));
                if (!parameterType)
                    return context.reportRecoverableError('Unable to determine LLVM types for constructor parameters', classDecl.constructor.loc);
                constructorParameterTypes.push(parameterType as NativeType<LLVMIRType>);
            }
            const constructorFunctionParameters: { name: string; type: LLVMIRType }[] = [{ name: 'this', type: { kind: 'ptr', to: thisStruct } }];
            for (let parameterIndex = 0; parameterIndex < constructorParameters.length; parameterIndex++)
                constructorFunctionParameters.push({ name: constructorParameters[parameterIndex]!.name as string, type: constructorParameterTypes[parameterIndex]!.native });

            const thisType = { kind: 'ptr', to: thisStruct } as const;
            context.enterScope(classDecl.constructor.body!);
            const constructorFn: LLVMIRFunction = {
                kind: 'function',
                name: constructorName,
                returnType: llvmVoidType,
                parameters: constructorFunctionParameters,
                blocks: [context.currentBlock!],
            };

            // a `new Later()` emitted before this class left a `declare`: replace it
            const staleConstructor = context.module?.functions.findIndex(existing => existing.name === constructorName && existing.blocks.length === 0) ?? -1;
            if (staleConstructor >= 0)
                context.module!.functions.splice(staleConstructor, 1);
            context.module?.functions.push(constructorFn);

            context.registerVariable({
                name: 'this',
                type: { kind: 'native', native: thisType },
                mutable: false,
                exported: false,
                isParameter: true,
                ssa: 'this',
            });
            const assignedInConstructor = assignedNames(classDecl.constructor.body);
            const outerDropScopesConstructor = context.dropScopes;
            context.dropScopes = [];
            enterParameterDrops(context, classDecl.constructor.parameters, assignedInConstructor);
            for (let constructorParameterIndex = 0; constructorParameterIndex < constructorParameters.length; constructorParameterIndex++)
            {
                const param = constructorParameters[constructorParameterIndex]!;
                const name = String(param.name);
                const type = getParameterNativeType(context, classDecl.constructor, name);
                if (!type)
                    return context.reportRecoverableError(`Unable to determine LLVM type for constructor parameter '${name}'`, param.loc);
                declareParameter(context, name, type.native, assignedInConstructor.has(name), { ...param });
            }

            const outerReturnType = context.currentReturnType;
            const outerTries = context.tryStack;
            context.tryStack = [];
            context.currentReturnType = llvmVoidType;
            const result = walker.emit(classDecl.constructor.body as Located & BlockStatement<Located & Statement>, context, walker);
            context.currentReturnType = outerReturnType;
            leaveParameterDrops(context, walker, classDecl.loc);
            context.dropScopes = outerDropScopesConstructor;
            context.tryStack = outerTries;

            const lastInstr = context.currentBlock!.instructions.at(-1);
            if (lastInstr?.kind !== 'ret')
            {
                context.currentBlock!.instructions.push({
                    kind: 'ret',
                });
            }

            if (!result.success)
            {
                context.exitScope(classDecl.constructor.body);
                return result;
            }

            context.exitScope(classDecl.constructor.body);
        }

        for (const method of classDecl.methods)
        {
            // an abstract method declares a slot of the class but emits nothing
            if (!method.body)
                continue;
            const methodName = `${classDecl.name}.${method.name}${clashSuffix(classDecl, method)}`;
            // (typed loops: natively the elements of these inherited lists are `any`, and an `any` index reads a property by name)
            const declaredParameters: { name?: unknown }[] = method.parameters as never;
            const methodParameterTypes: any[] = [];
            const methodParameterNames: string[] = [];
            for (let at = 0; at < declaredParameters.length; at++)
            {
                const parameterName: string = String(declaredParameters[at]!.name);
                methodParameterNames.push(parameterName);
                methodParameterTypes.push(getParameterNativeType(context, method, parameterName));
            }
            if (methodParameterTypes.some(type => !type))
                return context.reportRecoverableError(`Unable to determine LLVM types for method '${method.name}' parameters`, method.loc);

            const returnType = lowerSemanticType(
                method.returnType,
                context.executedPhases.llvmInferType as LLVMTypeInferenceContext,
            );
            if (returnType?.kind !== 'native')
                return context.reportRecoverableError(`Unable to determine LLVM return type for method '${method.name}'`, method.loc);

            const thisType = { kind: 'ptr', to: thisStruct } as const;
            if (!method.body)
                return context.reportRecoverableError(`Method '${method.name}' has no body`, method.loc);
            context.enterScope(method.body);
            const methodFn: LLVMIRFunction = {
                kind: 'function',
                name: methodName,
                returnType: returnType.native,
                parameters: [
                    ...(!method.static ? [{ name: 'this', type: thisType }] : []),
                    ...methodParameterNames.map((name, index) => ({ name, type: methodParameterTypes[index]!.native }))
                ],
                blocks: [context.currentBlock!],
                // `static inline name()`: checked pure once the module is emitted, copied into the modules that call it (inline-check.ts)
                ...((method as { isInline?: boolean }).isInline ? { attributes: [inlineAttribute], loc: method.loc } : {}),
            };
            const existingMethodIndex = context.module?.functions.findIndex(func => func.name === methodName) ?? -1;
            if (existingMethodIndex >= 0)
                context.module!.functions[existingMethodIndex] = methodFn;
            else
                context.module?.functions.push(methodFn);

            if (!method.static)
            {
                context.registerVariable({
                    name: 'this',
                    type: { kind: 'native', native: thisType },
                    mutable: false,
                    exported: false,
                    isParameter: true,
                    ssa: 'this',
                });
            }
            const assignedInMethod = assignedNames(method.body);
            const outerDropScopesMethod = context.dropScopes;
            context.dropScopes = [];
            enterParameterDrops(context, method.parameters, assignedInMethod);
            const methodParameters = method.parameters;
            for (let methodParameterIndex = 0; methodParameterIndex < methodParameters.length; methodParameterIndex++)
            {
                const param = methodParameters[methodParameterIndex]!;
                const name = String(param.name);
                const type = getParameterNativeType(context, method, name);
                if (!type)
                    return context.reportRecoverableError(`Unable to determine LLVM type for method parameter '${name}'`, param.loc);
                declareParameter(context, name, type.native, assignedInMethod.has(name), { ...param });
            }

            const outerReturnType = context.currentReturnType;
            const outerTries = context.tryStack;
            context.tryStack = [];
            context.currentReturnType = returnType.native;
            const result = walker.emit(method.body as Located & BlockStatement<Located & Statement>, context, walker);
            context.currentReturnType = outerReturnType;
            leaveParameterDrops(context, walker, method.loc);
            context.dropScopes = outerDropScopesMethod;
            context.tryStack = outerTries;

            const lastInstr = context.currentBlock!.instructions.at(-1);
            if (lastInstr?.kind !== 'ret')
            {
                if (returnType.native === llvmVoidType)
                {
                    context.currentBlock!.instructions.push({
                        kind: 'ret',
                    });
                }
                else
                {
                    context.currentBlock!.instructions.push({
                        kind: 'ret',
                        value: zeroValue(returnType.native),
                    });
                }
            }

            if (!result.success)
            {
                context.exitScope(method.body);
                return result;
            }

            context.exitScope(method.body);
        }

        emitDestructor(context, classDecl, thisStruct);
        emitLibraryDestruction(context, classDecl, thisStruct);

        const semantic = semanticClass(context, classDecl.name);
        if (plain && semantic)
        {
            const staticInitializers = classDecl.properties.filter(prop => prop.static && prop.initializer).map(prop => ({
                name: prop.name,
                semantic: semantic.staticType.kind === 'object' ? semantic.staticType.properties.get(prop.name)?.type : undefined,
                emit: () =>
                {
                    const emitted = walker.emit(prop.initializer as unknown as LocatedASTNode, context, walker);
                    return emitted?.success && emitted.output && isValue(emitted.output) ? emitted.output : undefined;
                },
            }));
            emitPlainClassSupport(context, classDecl.name, semantic, classDecl.methods.filter(method => !method.static && method.body).map(method => method.name),
                classDecl.methods.filter(method => method.static && method.body && !(method as { kind?: string }).kind).map(method => ({
                    name: method.name,
                    symbol: `${classDecl.name}.${method.name}${clashSuffix(classDecl, method)}`,
                    arity: method.parameters.length,
                    rest: method.parameters.some(parameter => (parameter as { rest?: boolean }).rest),
                })),
                staticInitializers,
                (semantic.superClass as { constructorValueBase?: boolean } | undefined)?.constructorValueBase
                    ? () =>
                    {
                        const emitted = walker.emit(classDecl.extends as unknown as LocatedASTNode, context, walker);
                        return emitted?.success && emitted.output && isValue(emitted.output) ? emitted.output : undefined;
                    }
                    : undefined,
                (classDecl as { sourceName?: string }).sourceName ?? classDecl.name);
        }
        else if (semantic?.virtualSlots)
            emitVtableInit(context, classDecl.name, semantic, {
                kind: 'ptr',
                to: thisStruct,
            });
        // a clone of an imported generic class: every module that uses it defines it, the linker keeps one
        if ((classDecl as { sharedLinkage?: boolean }).sharedLinkage)
            shareDefinitions(context.module, `${classDecl.name}.`);
        return context;
    }
}

/** the type a property occupies in the struct: `inline origin: Point` stores the `Point` itself, not a pointer to it */
function storedType(prop: { inline?: boolean | undefined; type?: unknown }): NativeType<LLVMIRType>
{
    const type = prop.type as NativeType<LLVMIRType>;
    return prop.inline && type.native.kind === 'ptr' && type.native.to.kind === 'struct' ? { kind: 'native', native: type.native.to } : type;
}
