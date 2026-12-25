import { boxedTypeOf, emitBuiltinValue } from '../builtin-values.js';
import { propertyKeyFunctionOf } from '../../../runtime-classes.js';
import { hiddenConstructorArgumentsOf, templateOf } from '../../../runtime-classes.js';
import { emitPresence, guardedByChain } from './optional-chain.js';
import type { FunctionType } from '../../../semantic/plugins/type-inference/_types.js';
import { LLVMEmitPlugin, type CompilerResult, type IEmitPlugin, type ILLVMEmitPlugin, type LLVMOutput, type LLVMTypeInferenceContext } from '../../emit-plugin.js';

import { MemberExpression } from '../../../../parser/expressions/member-expression.js';
import { ParameterExpression } from '../../../../parser/expressions/parameter-expression.js';
import { ConstantExpression } from '../../../../parser/expressions/constant-expression.js';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import { f64Type, i1Type, i32Type, isValue, type LLVMIRModule, type LLVMIRStructType, type LLVMIRType, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { ASTNode, Located, LocatedASTNode } from '../../../../shared/extensions.js';
import type { ASTNoPhaseSupport, PipelineContext } from '../../../../pipeline/types.js';
import { augmentResults } from '../../../../pipeline/runner.js';
import type { ExpressionLite } from '../../../../parser/expressions/index.js';
import { functionProps, isFunctionValue, classOf, callMethod, callAccessor, emitDynamicKey, asPlainObject, asPointer, emitSingletonAccessor, plainClassOf, readProperty, readPropertyByKey, emitKey } from '../statements/plain-class.js';
import { undefinedFor, convertArgument, convertResult, isTypeParameter, isBoxedTypeParameter } from '../erasure.js';
import { boxingEnabled, boxValue, callBoxRuntime, callValueFunction, dynamicMembersEnabled, isValuePointer, valuePointer } from '../value-emit.js';
import { declareRuntimeFunction } from '../runtime-declare.js';
import { erasedSlotType, getActiveSemanticVariableType, getSemanticType, lowerSemanticType } from '../type-inference/inferred-type.js';
import { ensureFunctionDeclared, emitMethodCallOn } from '../statements/vtable.js';
import { definingStaticClass, isBoxedTypeParamName, lookupRegisteredClass } from '../../../semantic/plugins/type-inference/_inheritance.js';
import { emitTruthiness } from '../../truthiness.js';
import { closurePointer, emitFunctionValue, restShape } from '../statements/closure.js';
import { coerceNumeric } from '../../numeric-coerce.js';
import { cast, fromSlot, slotType } from '../slots.js';
import { isStructValue, structAddress } from '../value-types.js';
import type { Type } from '../../../semantic/plugins/type-inference/_types.js';
import { emitCStringLiteral } from '../operators/ecmascript-string-cstring.js';
import { elementAddress, inlineArrayAddress, inlineArrayTypeOf, storesStructInline } from './inline-array-emit.js';
import { emitArrayFieldPointer, isLLVMArrayType, loadElement, loadElementInRange, strideOf, isTypedArrayStruct, typedArrayData, unsignedIndex } from './array-emit.js';
import { pointeeOf, isPointer } from '../../../../llvm-adapter/llvm-ir-ast.js';

/**
 * A clone of a runtime collection met in a module that did not make it (`other.items.size`, a `Map<string, Node>` field of an imported
 * class): its struct is unknown here. Every clone is laid out as the erased class, so that layout is declared under the clone's name.
 */
function collectionLayout(context: LLVMCodeGenContext, struct: LLVMIRStructType): LLVMIRStructType | undefined
{
    const name: string = String(struct.name).replace(/^%?class\./, '');
    const template: string = templateOf(name);
    if (template === name || !hiddenConstructorArgumentsOf(name) || context.module!.globals.some(global => global.name === `class.${name}`))
        return undefined;
    const knownModules = context.options.compiledModules;
    if (!knownModules)
        return undefined;
    for (const knownModule of knownModules.values())
    {
        const knownIR = knownModule.output?.ir as LLVMIRModule | undefined;
        if (!knownIR)
            continue;
        for (const global of knownIR.globals)
            if (global.name === `class.${template}` && global.type.kind === 'struct')
            {
                const known = global.type as LLVMIRStructType;
                const layout: LLVMIRStructType = { kind: 'struct', name: `class.${name}`, fields: known.fields };
                context.module!.globals = context.module!.globals.filter(existing => existing.name !== `%class.${name}`);
                context.module!.globals.push({ kind: 'global', name: `class.${name}`, type: layout });
                const fields: { name: string; type: LLVMIRType }[] = [];
                for (const field of known.fields.keys())
                    fields.push({ name: field, type: known.fields.get(field)! });
                context.registerClassFields(name, fields);
                return layout;
            }
    }
    return undefined;
}

export class MemberEmitPlugin extends LLVMEmitPlugin<Located & MemberExpression<any, any, any>>
{
    can_walk(expression: LocatedASTNode): expression is Located & (MemberExpression<any, any, any>)
    {
        return 'type' in expression
            && expression.type === 'member';
    }

    walk(expression: Located & (MemberExpression<any, any, any>), context: PipelineContext<any>, walker: ASTNoPhaseSupport): CompilerResult<LocatedASTNode>
    {
        augmentResults(context, walker.walk(expression.source as ASTNode as LocatedASTNode, context, walker));

        augmentResults(context, walker.walk(expression.member as ASTNode as LocatedASTNode, context, walker));

        return context.pass(expression);
    }

    can_emit(node: LocatedASTNode, context: LLVMCodeGenContext, root: IEmitPlugin<LLVMOutput, LocatedASTNode, LLVMCodeGenContext, any>, previous?: (Located & ExpressionLite) | undefined): boolean
    {
        return 'type' in node && node.type === 'member';
    }

    /** `a?.b`: `b` of `a`, or the zero value when `a` is null; `a` is evaluated once */
    private emitOptional(expression: Located & (MemberExpression<any, any, any>), context: LLVMCodeGenContext, walker: ILLVMEmitPlugin): CompilerResult
    {
        const sourceResult = walker.emit(expression.source as ASTNode as LocatedASTNode, context, walker);
        if (!sourceResult?.success || !sourceResult.output || !isValue(sourceResult.output))
            return sourceResult ?? context.reportRecoverableError('Failed to emit source expression');
        const source = sourceResult.output;
        const resultType = (context.getType(expression) ?? i32Type) as LLVMIRType;
        // the absent result is `undefined` (NaN for numbers)
        const zero: LLVMIRValue = undefinedFor(resultType);
        const instructions = () => context.currentBlock!.instructions;
        const slot = context.nextSSA();
        instructions().push({ kind: 'alloca', result: slot, type: resultType });
        const slotValue: LLVMIRValue = { kind: 'ssa', name: slot, type: { kind: 'ptr', to: resultType } };
        instructions().push({ kind: 'store', value: zero, ptr: slotValue });
        const present = emitPresence(source, context);
        const bodyLabel = context.nextLabel('opt_body'), endLabel = context.nextLabel('opt_end');
        if (present)
            instructions().push({ kind: 'condbr', condition: present, thenLabel: bodyLabel, elseLabel: endLabel }, { kind: 'label', text: bodyLabel });
        context.precomputed.set(expression.source as object, source);
        const wasOptional = expression.optional;
        expression.optional = false;
        (expression as { chainGuarded?: boolean }).chainGuarded = true;
        let result: CompilerResult;
        try
        {
            result = this.emit(expression, context, walker);
        }
        finally
        {
            expression.optional = wasOptional;
            (expression as { chainGuarded?: boolean }).chainGuarded = false;
            context.precomputed.delete(expression.source as object);
        }
        if (!result.success || !result.output || !isValue(result.output))
            return result;
        const converted = coerceNumeric(result.output, resultType, context) ?? result.output;
        instructions().push({ kind: 'store', value: converted, ptr: slotValue });
        if (present)
            instructions().push({ kind: 'br', label: endLabel }, { kind: 'label', text: endLabel });
        const loaded = context.nextSSA();
        instructions().push({ kind: 'load', result: loaded, type: resultType, ptr: slotValue });
        return context.pass({ kind: 'ssa', name: loaded, type: resultType });
    }

    /** `Class.field` where `field` is a static property: a load of the global `Class.field`. */
    private emitStaticRead(expression: Located & MemberExpression<any, any, any>, context: LLVMCodeGenContext): CompilerResult | undefined
    {
        const source = expression.source as { type?: string; name?: unknown };
        if (source.type !== 'param' || typeof source.name !== 'string')
            return undefined;
        const fieldName = String((expression.member as ConstantExpression<unknown>).value);
        // a static method of a built-in is the runtime function its type names
        const own = this.builtInMethod(expression, context);
        if (own)
            return this.emitStaticMethodValue(expression, context, source.name, fieldName, own);
        // a built-in class is not registered: its type is what the name was inferred as
        const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
        const inferred = typeContext ? getSemanticType(typeContext, expression.source as ASTNode as LocatedASTNode) : undefined;
        // a variable that holds a class (`c: typeof A`): which one is only known at run time, so the property is looked up there
        if (inferred?.kind === 'class' && inferred.classValue && !inferred.classValue.native && !(source as { classValue?: string }).classValue)
            return undefined;
        const cls = lookupRegisteredClass(String(source.name).replace(/^#/, '')) ?? (inferred?.kind === 'class' ? inferred : undefined);
        const descriptor = cls?.staticType.kind === 'object' ? cls.staticType.properties.get(fieldName) : undefined;
        // the symbol of an inherited static member is the one of the class that declares it
        const definer = cls && definingStaticClass(cls, fieldName);
        // `static get x()`: a call of the static method `Class.__get_x`
        const accessor = definer?.accessors?.get(fieldName);
        if (cls && accessor?.static && accessor.get)
        {
            const getter = ensureFunctionDeclared(context, `${definer!.name}.__get_${fieldName}`);
            if (!getter)
                return context.reportRecoverableError(`Unable to find the static getter '${cls.name}.${fieldName}'`, expression.loc);
            const result = context.nextSSA();
            context.currentBlock!.instructions.push({
                kind: 'call', result,
                func: { kind: 'var', name: getter.name, type: { kind: 'function', returnType: getter.returnType, parameters: getter.parameters } },
                args: [], type: getter.returnType,
            });
            const expected = context.getType(expression) ?? getter.returnType;
            return context.pass(convertResult(context, { kind: 'ssa', name: result, type: getter.returnType }, expected));
        }
        if (!cls || !descriptor || accessor?.static)
            return undefined;
        // (a static method is its function, also in a plain class: the closure on the constructor object expects a receiver)
        if (descriptor.type.kind === 'function' && !cls.staticFields?.has(fieldName))
            return this.emitStaticMethodValue(expression, context, definer!.name, fieldName, descriptor.type);
        const type = context.getType(expression);
        if (!type)
            return context.reportRecoverableError(`Unable to determine type of static '${cls.name}.${fieldName}'`, expression.loc);
        if (cls.native === false)
            return context.pass(readProperty(context, emitSingletonAccessor(context, cls.name, '__ctor'), fieldName, type));
        const globalName = `${definer!.name}.${fieldName}`;
        if (!context.module.globals.some(global => global.name === globalName))
            context.module.globals.push({ kind: 'global', name: globalName, type, external: true });
        const result = context.nextSSA();
        context.currentBlock!.instructions.push({ kind: 'load', result, type, ptr: { kind: 'var', name: globalName, type: { kind: 'ptr', to: type } } });
        return context.pass({ kind: 'ssa', name: result, type });
    }

    /** the signature of `Name.method` when `Name` is a built-in whose method names its runtime function */
    private builtInMethod(expression: Located & MemberExpression<any, any, any>, context: LLVMCodeGenContext): FunctionType<any> | undefined
    {
        const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
        const type = typeContext ? getSemanticType(typeContext, expression as ASTNode as LocatedASTNode) : undefined;
        return type?.kind === 'function' && (type as { implementation?: string }).implementation ? type : undefined;
    }

    /** `const f = C.method`: a closure around the static method, like a named function used as a value */
    private emitStaticMethodValue(expression: Located & MemberExpression<any, any, any>, context: LLVMCodeGenContext, className: string, method: string, signature: FunctionType<any>): CompilerResult
    {
        const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext;
        const lower = (type: Type<any>): LLVMIRType | undefined =>
        {
            const lowered = lowerSemanticType(type, typeContext);
            return lowered?.kind === 'native' ? lowered.native : undefined;
        };
        const returnType = lower(signature.returnType);
        const parameters = signature.parameters.map(parameter => ({ name: String(parameter.name), type: lower(parameter.type) }));
        if (!returnType || parameters.some(parameter => !parameter.type))
            return context.reportRecoverableError(`Unable to take '${className}.${method}' as a value`, expression.loc);
        // a built-in static method names the runtime function that implements it
        const implementation = (signature as { implementation?: string }).implementation;
        if (implementation && !declareRuntimeFunction(context, implementation))
            return context.reportRecoverableError(`Runtime function ${implementation} is not available`, expression.loc);
        return context.pass(emitFunctionValue(context, implementation ?? `${className}.${method}`, returnType, parameters as { name: string; type: LLVMIRType }[], restShape(signature.parameters)));
    }

    /**
     * `result.output` where `output` is declared with a type parameter of a generic interface (`PipelineRunResult<T>`, marked `T$box`): generic code
     * and object literals store a tagged box in that slot, whatever the argument is at this use.
     */
    private readsGenericSlot(expression: Located & MemberExpression<any, any, any>, name: string, context: LLVMCodeGenContext): boolean
    {
        if (!boxingEnabled(context))
            return false;
        const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
        let source = typeContext ? getSemanticType(typeContext, expression.source as ASTNode as LocatedASTNode) : undefined;
        let declared = declaredPropertyOf(source, name, typeContext);
        // a property declared as a union of different representations (`'a' | ('a' | 'b')[]`) holds a tagged box
        if (declared && (declared.kind === 'union' || declared.kind === 'typeRef'))
        {
            const loweredDeclared = lowerSemanticType(declared, typeContext);
            if (loweredDeclared?.kind === 'native' && isValuePointer(loweredDeclared.native))
                return true;
        }
        if (declared?.kind === 'union')
        {
            const present = declared.members.filter(member => !(member.kind === 'primitive' && (member.name === 'undefined' || member.name === 'null')));
            if (present.length === 1)
                declared = present[0];
        }
        // (the parameters of an interface are marked `T$box` but not registered by name: the suffix decides)
        return !!declared && (declared.kind === 'typeParam' || declared.kind === 'typeRef' && !declared.base && !declared.typeArgs?.length) && isBoxedTypeParamName((declared as { name?: string }).name);
    }

    /**
     * `o[k]` / `o["a"]` read through the index signature of a record whose values are `unknown` / `any`: the slot holds a tagged box, whatever
     * type narrowing gives the expression (`t["a"] = "x"` narrows the read to string). The declared type decides the slot representation.
     */
    private readsBoxedSlot(expression: Located & MemberExpression<any, any, any>, context: LLVMCodeGenContext): boolean
    {
        if (!boxingEnabled(context))
            return false;
        const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
        let source = typeContext ? getSemanticType(typeContext, expression.source as ASTNode as LocatedASTNode) : undefined;
        // `Record<K, V>` arrives as a reference to the generic alias: its value type is the second argument
        let valueType: Type<any> | undefined;
        let properties: ReadonlyMap<unknown, unknown> = new Map();
        // whether the receiver's type is (a reference to) a `Record`: only then is an `any` access type a statement about its values
        let namesRecord = false;
        for (let depth = 0; source && depth < 6 && !valueType; depth++)
        {
            if (source.kind === 'typeRef' && source.name === 'Record')
                namesRecord = true;
            if (source.kind === 'object')
            {
                valueType = source.indexSignature?.valueType;
                properties = source.properties;
            }
            else if (source.kind === 'typeRef' && source.name === 'Record' && source.typeArgs?.length === 2)
                valueType = source.typeArgs[1];
            else if (source.kind === 'typeRef' || source.kind === 'generic')
                source = source.base as typeof source | undefined;
            else
                break;
        }
        // an alias whose arguments were not kept (`Record<string, unknown>` seen through its generic): the type of the access itself, when not narrowed
        if (namesRecord && (!valueType || valueType.kind === 'typeRef' || valueType.kind === 'typeParam'))
        {
            const own = typeContext ? getSemanticType(typeContext, expression as unknown as LocatedASTNode) : undefined;
            if (own?.kind === 'primitive' && (own.name === 'unknown' || own.name === 'any'))
                valueType = own;
        }
        if (valueType?.kind !== 'primitive' || (valueType.name !== 'unknown' && valueType.name !== 'any'))
            return false;
        const member = expression.member as { type?: string; value?: unknown };
        return !(member.type === ExpressionType.ConstantExpression && typeof member.value === 'string' && properties.has(member.value));
    }

    /** the constant of `Enum.Member` when `Enum` is an enum (declared here or exported by another module) */
    private enumMemberValue(expression: Located & MemberExpression<any, any, any>, context: LLVMCodeGenContext): string | number | undefined
    {
        return enumMemberValueOf(expression, context);
    }

    emit(expression: Located & (MemberExpression<any, any, any>), context: LLVMCodeGenContext, walker: ILLVMEmitPlugin): CompilerResult
    {
        if (expression.optional || guardedByChain(expression))
            return this.emitOptional(expression, context, walker);
        const isIndexAccess = expression.member.type !== ExpressionType.ConstantExpression
            || typeof (expression.member as ConstantExpression<unknown>).value !== 'string';
        const marks = expression as { builtinMember?: string; builtinRead?: string };
        // a method of a built-in read without a call (`Math.floor`), where `any` is expected: the one the built-in's value has
        if (marks.builtinMember && boxedTypeOf(context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined, expression))
            return context.pass(callBoxRuntime(context, 'AnyMembers.read', [emitBuiltinValue(context, marks.builtinMember), emitKey(context, (expression.member as ConstantExpression<string>).value)], valuePointer));
        const staticRead = isIndexAccess ? undefined : this.emitStaticRead(expression, context);
        if (staticRead)
            return staticRead;

        // `Enum.Member`: an enum is compile-time only, emit the member's constant
        if (!isIndexAccess)
        {
            const enumValue = this.enumMemberValue(expression, context);
            if (typeof enumValue === 'string' && isCStringEnumMember(expression, context))
                return context.pass(emitCStringLiteral(context, enumValue));
            if (enumValue !== undefined)
                return walker.emit(Object.assign(new ConstantExpression(enumValue), { loc: expression.loc }) as unknown as LocatedASTNode, context, walker);
        }

        // an element of an inline array (`p.id[i]`), or its length: read through the address of the array in the struct
        if (isIndexAccess && inlineArrayTypeOf(expression.source as ASTNode, context))
        {
            const element = elementAddress(expression, context, walker);
            if ('failure' in element)
                return element.failure;
            // a row (`t.rows[r]`) is only used to index further: its address stands for it
            if (element.element.kind === 'array')
                return context.pass(element.address);
            const loaded = context.nextSSA();
            context.currentBlock!.instructions.push({ kind: 'load', result: loaded, type: element.element, ptr: element.address });
            return context.pass({ kind: 'ssa', name: loaded, type: element.element });
        }
        // `p.id` on its own (a call argument): an inline array decays to the address of its first element, as in C
        if (!isIndexAccess && inlineArrayTypeOf(expression as ASTNode, context))
        {
            const address = inlineArrayAddress(expression, context, walker);
            return 'failure' in address ? address.failure : context.pass(address.address);
        }
        const inlineLength = !isIndexAccess && (expression.member as ConstantExpression<unknown>).value === 'length' ? inlineArrayTypeOf(expression.source as ASTNode, context) : undefined;
        if (inlineLength)
            return context.pass({ kind: 'const-int', value: inlineLength.count, type: i32Type });

        const sourceResult = walker.emit(expression.source as ASTNode as LocatedASTNode, context, walker);
        if (!sourceResult?.success || !sourceResult.output)
        {
            if (!sourceResult?.output)
                return context.reportRecoverableError('Failed to emit source expression');
            return augmentResults<LLVMOutput>(context, sourceResult);
        }


        // a member every built-in value has (`x.constructor`): the runtime looks at what the receiver is
        if (marks.builtinRead && boxedTypeOf(context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined, expression) && isValue(sourceResult.output))
        {
            const receiver = isValuePointer(sourceResult.output.type) ? sourceResult.output : boxValue(context, sourceResult.output);
            if (receiver)
                return context.pass(callBoxRuntime(context, marks.builtinRead, [receiver], valuePointer));
        }

        // `f.name` on a function value: a property of its bag
        const functionSource = isValue(sourceResult.output) && isFunctionValue(context, expression.source);
        const plainSource = isValue(sourceResult.output) ? (functionSource ? functionProps(context, sourceResult.output) : sourceResult.output) : undefined;
        // property hook: `o[k]` / `o.name` on a plain class that defines `__get(key)` (`Proxy`) for a name the class does not declare
        const hookClass = plainSource ? plainClassOf(context, expression.source) : undefined;
        const hookName = expression.member.type === ExpressionType.ConstantExpression ? (expression.member as ConstantExpression<unknown>).value : undefined;
        if (plainSource && hookClass?.instanceType.kind === 'object' && hookClass.instanceType.properties.has('__get')
            && !(typeof hookName === 'string' && (hookClass.instanceType.properties.has(hookName) || hookName.startsWith('__') || hookClass.accessors?.has(hookName))))
        {
            const keyResult = walker.emit(expression.member as ASTNode as LocatedASTNode, context, walker);
            if (!keyResult.success || !isValue(keyResult.output))
                return keyResult.success ? context.reportRecoverableError('The property key did not produce a value', expression.loc) : keyResult;
            const expected = context.getType(expression) ?? valuePointer;
            const boxed = callMethod(context, plainSource, '__get', valuePointer, [{ name: 'key', type: keyResult.output.type }], [keyResult.output]);
            return context.pass(convertResult(context, boxed!, expected));
        }
        // `.length` of a tagged `any` / `unknown` value: the runtime looks at the tag (array, string)
        if (!isIndexAccess && hookName === 'length' && boxingEnabled(context) && plainSource && isValuePointer(plainSource.type))
        {
            // (the runtime of dynamic members also knows functions, whose `length` is a property)
            const members = ensureFunctionDeclared(context, 'AnyMembers.lengthOf');
            const callee = members ? 'AnyMembers.lengthOf' : 'Value.lengthOf';
            const lengthOf = members ?? ensureFunctionDeclared(context, callee);
            if (lengthOf)
            {
                // (the key first: SSA numbers follow the order of the instructions)
                const args = members ? [plainSource, emitKey(context, 'length')] : [plainSource];
                const result = context.nextSSA();
                context.currentBlock!.instructions.push({
                    kind: 'call', result,
                    func: { kind: 'var', name: callee, type: { kind: 'function', returnType: lengthOf.returnType, parameters: lengthOf.parameters } },
                    args, type: lengthOf.returnType,
                });
                return context.pass(convertResult(context, { kind: 'ssa', name: result, type: lengthOf.returnType }, context.getType(expression) ?? valuePointer));
            }
        }
        // `f.name` on a function value: what the runtime of dynamic members reads (the `prototype` it makes on first read, and what it
        // cannot give as a value yet)
        if (functionSource && !isIndexAccess && typeof hookName === 'string' && boxingEnabled(context) && dynamicMembersEnabled(context))
        {
            const boxed = boxValue(context, sourceResult.output as LLVMIRValue);
            if (boxed)
            {
                const read = callBoxRuntime(context, 'AnyMembers.read', [boxed, emitKey(context, hookName)], valuePointer);
                return context.pass(convertResult(context, read, context.getType(expression) ?? valuePointer));
            }
        }
        const plainClass = isIndexAccess || !plainSource ? undefined : plainClassOf(context, expression.source);
        // a JSObject pointer whose class the inference could not name (e.g. `list[i].field`) is still a plain object
        const anonymousObject = (functionSource && !isIndexAccess) || !isIndexAccess && !plainClass && !classOf(context, expression.source) && plainSource?.type.kind === 'ptr' && plainSource.type.to.kind === 'struct' && plainSource.type.to.name === 'class.JSObject';
        if ((plainClass || anonymousObject) && plainSource)
        {
            const name = String((expression.member as ConstantExpression<unknown>).value);
            const expected = context.getType(expression) ?? i32Type;
            if (plainClass?.accessors?.get(name)?.get && !plainClass.accessors.get(name)!.static)
                return context.pass(convertResult(context, callAccessor(context, plainSource, '__get_', name, expected, [])!, expected));
            // a field declared with a type parameter of a plain class holds a tagged box: read it as such, then convert to what this use site sees
            if (plainClass?.instanceType.kind === 'object' && isBoxedTypeParameter(plainClass.instanceType.properties.get(name)?.type))
                return context.pass(convertResult(context, readProperty(context, plainSource, name, valuePointer), expected));
            if (this.readsBoxedSlot(expression, context) || this.readsGenericSlot(expression, name, context))
                return context.pass(convertResult(context, readProperty(context, plainSource, name, valuePointer), expected));
            // (an accessor, `get name()`, is a property too: the read calls its getter, whatever the class)
            return context.pass(readProperty(context, plainSource, name, expected));
        }

        // `o[key]` on a boxed value (`unknown` narrowed to an object by a type guard) with a string key: the box holds a plain object
        const keyType = isIndexAccess ? context.getType(expression.member) : undefined;
        // `value[key]` where the box and the key are known only at run time: the box may hold an array or a string as well as an object
        if (isIndexAccess && isTaggedBox(plainSource) && dynamicMembersEnabled(context) && isRuntimeKey(keyType) && !classOf(context, expression.source))
        {
            const keyResult = walker.emit(expression.member as ASTNode as LocatedASTNode, context, walker);
            if (!keyResult.success || !isValue(keyResult.output))
                return keyResult.success ? context.reportRecoverableError('The property key did not produce a value', expression.loc) : keyResult;
            const read = callBoxRuntime(context, 'AnyMembers.readByKey', [plainSource!, convertArgument(context, keyResult.output, valuePointer)], valuePointer);
            return context.pass(convertResult(context, read, context.getType(expression) ?? valuePointer));
        }
        let boxedObject: LLVMIRValue | undefined = undefined;
        if (isIndexAccess && isTaggedBox(plainSource) && keyType?.kind === 'ptr' && keyType.to.kind === 'struct' && (keyType.to.name === 'class.ECMAScriptString' || keyType.to.name === 'class.Value' || propertyKeyFunctionOf(String(keyType.to.name))))
            boxedObject = asPlainObject(context, plainSource!);
        const objectSource = boxedObject ?? plainSource;
        // `o[key]` on a plain object with a runtime (string) key
        if (isIndexAccess && objectSource && objectSource.type.kind === 'ptr' && objectSource.type.to.kind === 'struct' && objectSource.type.to.name === 'class.JSObject'
            && !classOf(context, expression.source))
        {
            const keyResult = walker.emit(expression.member as ASTNode as LocatedASTNode, context, walker);
            if (!keyResult.success || !isValue(keyResult.output))
                return keyResult.success ? context.reportRecoverableError('The property key did not produce a value', expression.loc) : keyResult;
            const expected = context.getType(expression) ?? i32Type;
            // (a key held in a box, `phase: TPhase` or a symbol, becomes its property key at run time: `emitDynamicKey`)
            const key = emitDynamicKey(context, keyResult.output);
            if (this.readsBoxedSlot(expression, context))
                return context.pass(convertResult(context, readPropertyByKey(context, objectSource, key, valuePointer), expected));
            return context.pass(readPropertyByKey(context, objectSource, key, expected));
        }

        // a string literal is typed `i64` while inferring and becomes an `ECMAScriptString` when emitted (`'abc'.length`): the emitted value decides
        // a field of a struct value is read where the value is: its variable, or a copy (`this` of a struct's method is already its address)
        if (isValue(sourceResult.output) && isStructValue(sourceResult.output.type))
            sourceResult.output = structAddress(context, expression.source, sourceResult.output);
        let inferredSourceType = context.getType(expression.source);
        if (isStructValue(inferredSourceType) && isValue(sourceResult.output) && isPointer(sourceResult.output.type))
            inferredSourceType = sourceResult.output.type;
        const sourceType = expression.source.type === ExpressionType.ConstantExpression && typeof (expression.source as ConstantExpression<unknown>).value === 'string'
            && isValue(sourceResult.output) && isPointer(sourceResult.output.type) ? sourceResult.output.type : inferredSourceType;
        // `s[i]` on a string: `s.charAt(i)`
        if (isIndexAccess && sourceType?.kind === 'ptr' && sourceType.to.kind === 'struct' && sourceType.to.name === 'class.ECMAScriptString' && isValue(sourceResult.output))
        {
            const charAt = ensureFunctionDeclared(context, 'ECMAScriptString.charAt');
            const indexResult = walker.emit(expression.member as ASTNode as LocatedASTNode, context, walker);
            if (!charAt)
                return context.reportRecoverableError('Unable to index a string: ECMAScriptString.charAt is not available', expression.loc);
            if (!indexResult?.success || !indexResult.output || !isValue(indexResult.output))
                return indexResult ?? context.reportRecoverableError('Unable to index a string', expression.loc);
            const index = coerceNumeric(indexResult.output, charAt.parameters[1]!.type, context) ?? indexResult.output;
            const result = context.nextSSA();
            context.currentBlock!.instructions.push({
                kind: 'call', result,
                func: { kind: 'var', name: 'ECMAScriptString.charAt', type: { kind: 'function', returnType: charAt.returnType, parameters: charAt.parameters } },
                args: [sourceResult.output, index], type: charAt.returnType,
            });
            return context.pass({ kind: 'ssa', name: result, type: charAt.returnType });
        }
        // a tagged `any` / `unknown` value indexed by a number: the runtime looks at the tag (array element, string character)
        if (isIndexAccess && sourceType?.kind === 'ptr' && sourceType.to.kind === 'struct' && sourceType.to.name === 'class.Value' && isValue(sourceResult.output))
        {
            const indexAt = ensureFunctionDeclared(context, 'Value.indexAt');
            if (indexAt)
            {
                const indexResult = walker.emit(expression.member as ASTNode as LocatedASTNode, context, walker);
                if (!indexResult?.success || !indexResult.output || !isValue(indexResult.output))
                    return indexResult ?? context.reportRecoverableError('Unable to index a tagged value', expression.loc);
                const index = coerceNumeric(indexResult.output, indexAt.parameters[1]!.type, context) ?? indexResult.output;
                const result = context.nextSSA();
                context.currentBlock!.instructions.push({
                    kind: 'call', result,
                    func: { kind: 'var', name: 'Value.indexAt', type: { kind: 'function', returnType: indexAt.returnType, parameters: indexAt.parameters } },
                    args: [sourceResult.output, index], type: indexAt.returnType,
                });
                // the element is a box; where its static type is a concrete object / string the box is unwrapped
                const expectedElement = context.getType(expression);
                const boxedElement: LLVMIRValue = { kind: 'ssa', name: result, type: indexAt.returnType };
                // (an array that was typed before it was boxed holds the concrete values themselves: reinterpret, do not unbox)
                const indexTypeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
                const indexedSemantic = indexTypeContext ? getSemanticType(indexTypeContext, expression.source as unknown as LocatedASTNode) : undefined;
                const holdsBoxes = indexedSemantic?.kind === 'primitive' && (indexedSemantic.name === 'any' || indexedSemantic.name === 'unknown');
                if (expectedElement && !isValuePointer(expectedElement) && isPointer(expectedElement))
                    return context.pass(holdsBoxes ? convertResult(context, boxedElement, expectedElement) : cast(context, 'bitcast', boxedElement, expectedElement));
                return context.pass(boxedElement);
            }
        }
        if (isIndexAccess)
        {
            if (!sourceType || !isPointer(sourceType) || !isValue(sourceResult.output))
                return context.reportRecoverableError('Indexed access requires a pointer-backed value', expression.loc);

            const pointee = pointeeOf(sourceType);
            const indexResult = walker.emit(expression.member as ASTNode as LocatedASTNode, context, walker);
            if (!indexResult?.success || !indexResult.output || !isValue(indexResult.output))
                return indexResult ?? context.reportRecoverableError('Failed to emit array index', expression.loc);

            // `a[i]` with a `number` (double) index: the gep needs an integer
            // an index typed `any` / `unknown` is a tagged box: its number
            const rawIndex = boxingEnabled(context) && isValuePointer(indexResult.output.type)
                ? callValueFunction(context, 'toNumber', [indexResult.output], f64Type)
                : indexResult.output;
            let indexValue = rawIndex.type.kind === 'double' || rawIndex.type.kind === 'float'
                ? coerceNumeric(rawIndex, i32Type, context) ?? rawIndex
                : unsignedIndex(context, rawIndex);

            let dataPointer = sourceResult.output;
            let elementType = pointee;
            let tupleTarget: LLVMIRType | undefined;
            if (isLLVMArrayType(sourceType))
            {
                const dataField = emitArrayFieldPointer(context, sourceResult.output, 0, { kind: 'ptr', to: { kind: 'i8' } });
                const dataValue = context.nextSSA();
                context.currentBlock!.instructions.push({
                    kind: 'load',
                    result: dataValue,
                    type: { kind: 'ptr', to: { kind: 'i8' } },
                    ptr: dataField,
                });
                let memberType = context.getType(expression);
                if (!memberType)
                    return context.reportRecoverableError('Unable to determine array element type', expression.loc);
                // a tuple element is stored as a slot and converted to its own type after the load
                const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
                const semanticSource = typeContext ? getSemanticType(typeContext, expression.source as unknown as LocatedASTNode) : undefined;
                if (semanticSource?.kind === 'tuple')
                {
                    tupleTarget = memberType;
                    memberType = slotType;
                }
                // an `unknown[]` / `any[]` holds tagged boxes whatever type a cast gave this read (`xs[0] as string`): read the box, then convert
                const declaredElement = semanticSource?.kind === 'typeRef' && semanticSource.name === 'Array' ? semanticSource.typeArgs?.[0]
                    : semanticSource?.kind === 'class' && semanticSource.name === 'Array' ? semanticSource.appliedTypeArgs?.[0] : undefined;
                let boxedElementTarget: LLVMIRType | undefined;
                if (boxingEnabled(context) && declaredElement?.kind === 'primitive' && (declaredElement.name === 'unknown' || declaredElement.name === 'any'))
                {
                    boxedElementTarget = memberType;
                    memberType = valuePointer;
                }
                // every element is one slot: read it and convert it to the element type
                const data: LLVMIRValue = { kind: 'ssa', name: dataValue, type: { kind: 'ptr', to: { kind: 'i8' } } };
                // (the runtime's own modules are native code: they index their slots as they are)
                const element = memberType.kind === 'ptr' && !tupleTarget && indexValue.type.kind === 'i32' && dynamicMembersEnabled(context)
                    ? loadElementInRange(context, sourceResult.output, data, indexValue, memberType)
                    : loadElement(context, data, indexValue, memberType);
                if (boxedElementTarget)
                    return context.pass(convertResult(context, element, boxedElementTarget));
                if (tupleTarget)
                {
                    const converted = fromSlot(context, element, tupleTarget);
                    if (!converted)
                        return context.reportRecoverableError('Cannot convert a tuple element from its slot', expression.loc);
                    return context.pass(converted);
                }
                return context.pass(element);
            }
            else if (pointee.kind === 'opaque')
            {
                elementType = { kind: 'i8' };
                const castResult = context.nextSSA();
                context.currentBlock!.instructions.push({
                    kind: 'cast',
                    op: 'bitcast',
                    result: castResult,
                    value: sourceResult.output,
                    toType: { kind: 'ptr', to: elementType },
                });
                dataPointer = { kind: 'ssa', name: castResult, type: { kind: 'ptr', to: elementType } };
            }
            else if (isTypedArrayStruct(pointee) && context.getType(expression)?.kind !== undefined)
            {
                elementType = context.getType(expression)!;
                // (a `number` index as 64 bits: above 2^31 it is a large index, not a negative one)
                const wideIndex = rawIndex.type.kind === 'double' || rawIndex.type.kind === 'float' ? coerceNumeric(rawIndex, { kind: 'i64' }, context) ?? indexValue : indexValue;
                indexValue = wideIndex;
                dataPointer = typedArrayData(context, sourceResult.output, pointee, elementType, indexValue);
            }
            else if (pointee.kind === 'struct')
            {
            {
                const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
                const semantic = typeContext ? getSemanticType(typeContext, expression.source as unknown as LocatedASTNode) : undefined;
                return context.reportRecoverableError(`Indexed access is not supported on ${(pointee as { name?: string }).name}`, expression.loc);
            }
            }

            const elementPointer = context.nextSSA();
            context.currentBlock!.instructions.push({
                kind: 'gep',
                result: elementPointer,
                type: elementType,
                ptr: dataPointer,
                indices: [indexValue],
            });
            const memberType = tupleTarget ? slotType
                : pointee.kind === 'opaque'
                ? elementType
                : pointee.kind === 'struct' && isTypedArrayStruct(pointee)
                ? elementType
                : context.getType(expression) ?? elementType;
            const loadResult = context.nextSSA();
            context.currentBlock!.instructions.push({
                kind: 'load',
                result: loadResult,
                type: memberType,
                ptr: { kind: 'ssa', name: elementPointer, type: { kind: 'ptr', to: memberType } },
            });
            if (tupleTarget)
            {
                const converted = fromSlot(context, { kind: 'ssa', name: loadResult, type: memberType }, tupleTarget);
                if (!converted)
                    return context.reportRecoverableError('Cannot convert a tuple element from its slot', expression.loc);
                return context.pass(converted);
            }
            return context.pass({ kind: 'ssa', name: loadResult, type: memberType });
        }

        // `pointer.stride`: how many bytes one element of a `RawPointer<T>` takes (what the pointer is indexed by); the pointer itself is not read
        if (sourceType?.kind === 'ptr' && expression.member instanceof ConstantExpression && String((expression.member as unknown as { value: unknown }).value) === 'stride' && strideOf(sourceType.to) !== undefined)
            return context.pass({ kind: 'const-int', value: strideOf(sourceType.to)!, type: { kind: 'u32' } } as LLVMIRValue);

        // `pointer.elementFormat`: the stride, whether an element is real and whether it is signed, in one number: what reads it back without `T`
        if (sourceType?.kind === 'ptr' && expression.member instanceof ConstantExpression && String((expression.member as unknown as { value: unknown }).value) === 'elementFormat' && strideOf(sourceType.to) !== undefined)
        {
            const real = sourceType.to.kind === 'float' || sourceType.to.kind === 'double' ? 2 : 0;
            const signed = /^i\d/.test(sourceType.to.kind) ? 1 : 0;
            return context.pass({ kind: 'const-int', value: strideOf(sourceType.to)! * 4 + real + signed, type: { kind: 'u32' } } as LLVMIRValue);
        }

        if (!sourceType || sourceType.kind !== 'ptr' || sourceType.to.kind !== 'struct')
            return context.reportRecoverableError(`Cannot access member on non-struct type: ${JSON.stringify(sourceType)}`, expression.loc);

        const memberName = expression.member instanceof ConstantExpression
            ? String((expression.member as unknown as { value: unknown }).value)
            : undefined;

        if (!memberName)
            return context.reportRecoverableError('Member name must be an identifier', (expression.member as unknown as Located).loc);

        if (!isValue(sourceResult.output))
            return context.reportRecoverableError('Member source did not produce a valid value');

        if (isLLVMArrayType(sourceType) && memberName === 'length')
        {
            const lengthField = emitArrayFieldPointer(context, sourceResult.output, 1, i32Type);
            const length = context.nextSSA();
            context.currentBlock!.instructions.push({
                kind: 'load',
                result: length,
                type: i32Type,
                ptr: lengthField,
            });
            const lengthValue: LLVMIRValue = { kind: 'ssa', name: length, type: i32Type };
            // `length` is typed `number`, which lowers to double
            return context.pass(context.getType(expression)?.kind === 'double' ? coerceNumeric(lengthValue, f64Type, context) ?? lengthValue : lengthValue);
        }

        const accessorClass = lookupRegisteredClass(String(sourceType.to.name).replace(/^%?class\./, ''));
        if (accessorClass?.accessors?.get(memberName)?.get && !accessorClass.accessors.get(memberName)!.static)
        {
            const value = emitMethodCallOn(context, sourceResult.output, accessorClass, `__get_${memberName}`, []);
            if (!value)
                return context.reportRecoverableError(`Unable to call getter '${memberName}'`, expression.loc);
            return context.pass(convertResult(context, value, context.getType(expression)));
        }

        const structType = collectionLayout(context, sourceType.to) ?? sourceType.to;
        // `result.index` on what `exec` returned: the array is a `RegExpExecArray` (regexp.tsn), whose extra field the array struct does not name
        if (memberName === 'index' && String(structType.name).replace(/^%?class\./, '') === 'ECMAScriptArray')
        {
            // layout of a `RegExpExecArray` (`{ i8** vtable, i32 header, i8* data, i32 length, i32 kind, i32 capacity, i8* props, double index }`): `index` is at byte 48
            const bytes = asPointer(context, sourceResult.output, { kind: 'ptr', to: { kind: 'i8' } });
            const field = context.nextSSA();
            context.currentBlock!.instructions.push({
                kind: 'gep', result: field, type: { kind: 'i8' }, ptr: bytes,
                indices: [{ kind: 'const-int', value: 48, type: i32Type }],
            });
            const doublePointer = asPointer(context, { kind: 'ssa', name: field, type: { kind: 'ptr', to: { kind: 'i8' } } }, { kind: 'ptr', to: f64Type });
            const loaded = context.nextSSA();
            context.currentBlock!.instructions.push({ kind: 'load', result: loaded, type: f64Type, ptr: doublePointer });
            return context.pass(convertResult(context, { kind: 'ssa', name: loaded, type: f64Type }, context.getType(expression) ?? f64Type));
        }
        const fieldIndex = context.getFieldIndex ? context.getFieldIndex(structType, memberName) : 0;
        // a named member of a boxed value (`plugin.name` on a union of a class and its instance): read from the object the box holds
        if (fieldIndex < 0 && structType.name === 'class.Value')
        {
            // the box may hold an array or a string, which are not property bags
            if (memberName === 'length')
                return context.pass(convertResult(context, callValueFunction(context, 'lengthOf', [sourceResult.output], valuePointer), context.getType(expression) ?? valuePointer));

            // only the value knows what it is
            if (dynamicMembersEnabled(context))
                return context.pass(convertResult(context, callBoxRuntime(context, 'AnyMembers.read', [sourceResult.output, emitKey(context, memberName)], valuePointer), context.getType(expression) ?? valuePointer));

            const boxed = asPlainObject(context, sourceResult.output);
            if (boxed)
            {
                const expected = context.getType(expression) ?? valuePointer;
                return context.pass(convertResult(context, readProperty(context, boxed, memberName, valuePointer), expected));
            }
        }

        // no such field: a method read without being called (the call of a method is not compiled here)
        if (fieldIndex < 0)
            return context.reportRecoverableError(`'${memberName}' cannot be read as a value here: it is no field of ${String(structType.name).replace(/^%?class\./, '')}, and a method is only compiled as a call`, expression.loc);

        const gepResult = context.nextSSA();
        context.currentBlock!.instructions.push({
            kind: 'gep',
            result: gepResult,
            type: structType,
            ptr: sourceResult.output,
            indices: [
                { kind: 'const-int', value: 0, type: i32Type },
                { kind: 'const-int', value: fieldIndex, type: i32Type },
            ]
        });

        // an inline struct (`inline origin: Point`) is the field itself: its address is the value
        if (storesStructInline(context, structType, memberName))
            return context.pass({ kind: 'ssa', name: gepResult, type: context.getType(expression) as LLVMIRType ?? { kind: 'ptr', to: structType } });

        const expectedType = context.getType(expression) ?? i32Type;
        // a field declared with a type parameter (`v: T`) holds a slot; the use site sees the concrete type
        const erased = accessorClass?.instanceType.kind === 'object'
            && isTypeParameter(accessorClass.instanceType.properties.get(memberName)?.type);
        // (`map?.size` is `number | undefined`, a box, while the field holds the number itself: load that, then box it)
        const declared = accessorClass?.instanceType.kind === 'object' ? accessorClass.instanceType.properties.get(memberName)?.type as { name?: string } | undefined : undefined;
        const scalar = !isValuePointer(expectedType) ? undefined : declared?.name === 'number' ? f64Type : declared?.name === 'boolean' ? i1Type : undefined;
        const memberType = erased ? erasedSlotType : scalar ?? expectedType;
        const loadResult = context.nextSSA();
        context.currentBlock!.instructions.push({
            kind: 'load',
            result: loadResult,
            type: memberType,
            ptr: { kind: 'ssa', name: gepResult, type: { kind: 'ptr', to: memberType } }
        });

        return context.pass(convertResult(context, { kind: 'ssa', name: loadResult, type: memberType }, expectedType));
    }
}

/** a pointer to the tagged box `class.Value` (what an `any` / `unknown` value is) */
/** a key only the run time can tell from an index: a string, or a tagged value */
function isRuntimeKey(type: LLVMIRType | undefined): boolean
{
    return type?.kind === 'ptr' && type.to.kind === 'struct' && (type.to.name === 'class.ECMAScriptString' || type.to.name === 'class.Value');
}

function isTaggedBox(value: LLVMIRValue | undefined): boolean
{
    if (!value)
        return false;
    const type = value.type as { kind: string; to?: { kind: string; name?: string } };
    return type.kind === 'ptr' && type.to !== undefined && type.to.kind === 'struct' && type.to.name === 'class.Value';
}

/**
 * The declared type of property `name` on a receiver type: through references and generic bases, and into the members of an intersection.
 * (no `return` in the loop body: the natively compiled dialect numbers the instruction after it wrongly)
 */
function declaredPropertyOf(start: Type<any> | undefined, name: string, typeContext: LLVMTypeInferenceContext | undefined, depth = 0): Type<any> | undefined
{
    let source = start;
    let declared: Type<any> | undefined = undefined;
    for (let step = 0; source && step < 6 && !declared; step++)
    {
        if (source.kind === 'typeRef' || source.kind === 'generic')
        {
            // a name nothing bound (an interface of this or another module): the scope knows it
            let unresolved = source.kind === 'typeRef' && !source.base && source.name && typeContext ? getActiveSemanticVariableType(typeContext, source.name) : undefined;
            // an interface imported with `import type` only is not bound in this phase: the loaded modules export it
            if ((!unresolved || (unresolved.kind !== 'object' && unresolved.kind !== 'intersection')) && source.kind === 'typeRef' && !source.base && source.name && typeContext)
                for (const module of typeContext.modules.values())
                {
                    const exported = module.output?.exports[source.name];
                    if (exported?.kind === 'object' || exported?.kind === 'intersection')
                    {
                        unresolved = exported;
                        break;
                    }
                }
            source = (source.base ?? unresolved) as typeof source | undefined;
        }
        else if (source.kind === 'object')
        {
            declared = source.properties.get(name)?.type;
            source = undefined;
        }
        else if ((source.kind === 'intersection' || source.kind === 'union') && depth < 3)
        {
            // (`T | undefined`: the absent members have no properties)
            for (const member of source.members)
                if (!declared)
                    declared = declaredPropertyOf(member, name, typeContext, depth + 1);
            source = undefined;
        }
        else
            source = undefined;
    }
    return declared;
}

/** the enum `expression.source` names, if `expression` reads a member of one */
function enumTypeOf(expression: Located & MemberExpression<any, any, any>, context: LLVMCodeGenContext)
{
    const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
    let sourceType = typeContext ? getSemanticType(typeContext, expression.source as ASTNode as LocatedASTNode) : undefined;
    if (sourceType?.kind === 'typeRef' && !sourceType.base && sourceType.modulePath && sourceType.name)
    {
        const exported = context.options.compiledModules?.get(sourceType.modulePath)?.output?.exports?.[sourceType.name];
        if (exported)
            sourceType = exported as typeof sourceType;
    }
    return sourceType?.kind === 'enum' ? sourceType : undefined;
}

/** the value of `Enum.Member` (a compile-time constant), if `expression` is one */
export function enumMemberValueOf(expression: Located & MemberExpression<any, any, any>, context: LLVMCodeGenContext): string | number | undefined
{
    return enumTypeOf(expression, context)?.members.get(String((expression.member as ConstantExpression<unknown>).value));
}

/** is `expression` a member of a `cstring` enum (`enum Gesture: cstring`)? Its value is bytes of the program. */
function isCStringEnumMember(expression: Located & MemberExpression<any, any, any>, context: LLVMCodeGenContext): boolean
{
    return enumTypeOf(expression, context)?.underlying === 'cstring';
}

/** the text of a string literal, or of a string enum member (`Gesture.Tap`): what a `cstring` can be a program constant for */
export function constantStringOf(expression: unknown, context: LLVMCodeGenContext): string | undefined
{
    const node = expression as { type?: unknown; value?: unknown } | undefined;
    if (node?.type === ExpressionType.ConstantExpression)
        return typeof node.value === 'string' ? node.value : undefined;
    if (node?.type === ExpressionType.MemberExpression && (node as { member?: { type?: unknown; value?: unknown } }).member?.type === ExpressionType.ConstantExpression)
    {
        const value = enumMemberValueOf(node as Located & MemberExpression<any, any, any>, context);
        return typeof value === 'string' ? value : undefined;
    }
    return undefined;
}
